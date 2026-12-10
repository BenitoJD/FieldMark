/**
 * Notification domain: the single write path for in-app notifications plus the
 * in-process SSE hub used for live delivery.
 *
 * Every automatic event (leave decisions, overtime, cron reminders, review
 * cycles, announcements) goes through createNotificationBatch so org type
 * toggles, dedupe keys, JSON serialisation, live events and the audit context
 * are applied consistently. Admin sends use the same insert primitive.
 *
 * SINGLE-INSTANCE NOTE: the SSE hub is in-memory, matching the existing
 * single-instance cron assumption (see cron.ts). Moving to multiple replicas
 * requires an external pub/sub (e.g. PostgreSQL LISTEN/NOTIFY) before relying
 * on live delivery.
 */
import type { Response } from 'express';
import { query } from './db';
import { env } from './env';
import { getOrgTimeZone, timePartsInTimeZone } from './util';
import {
  DEFAULT_ENABLED_TYPES,
  buildDedupeKey,
  defaultOrgNotificationConfig,
  defaultPreferences,
  formatNotificationDate,
  isTypeEnabled,
  normalizeOrgConfig,
  normalizePreferences,
  resolveQuietHours,
  shouldSilence,
  type NotificationPriority,
  type NotificationType,
  type NotificationPreferences,
  type OrgNotificationConfig,
} from './notificationRules';

// ── row shapes / SQL fragments ──────────────────────────────────────────────
export interface NotificationRow {
  id: string;
  organization_id: string | null;
  user_id: string | null;
  type: string;
  title: string;
  message: string | null;
  is_read: boolean;
  read_at: string | null;
  priority: string;
  reference_id: string | null;
  reference_type: string | null;
  action_url: string | null;
  metadata: Record<string, unknown> | null;
  created: string;
  updated: string;
  [key: string]: unknown;
}

/** Columns of a notification row (unaliased — for INSERT ... RETURNING). */
export const NOTIFICATION_COLUMNS = [
  'id', 'organization_id', 'user_id', 'type', 'title', 'message', 'is_read',
  'read_at', 'priority', 'reference_id', 'reference_type', 'action_url',
  'metadata', 'created', 'updated',
].join(', ');

/** Same columns with the `n` table alias (for SELECT/UPDATE ... RETURNING n.col). */
export const NOTIFICATION_LIST_COLUMNS = NOTIFICATION_COLUMNS
  .split(', ')
  .map((column) => 'n.' + column)
  .join(', ');

const PREF_KEY_PREFIX = 'user_notif_prefs_';

// ── preferences & org config ────────────────────────────────────────────────
export async function getOrgNotificationConfig(orgId: string): Promise<OrgNotificationConfig> {
  try {
    const { rows } = await query<{ value: string | null }>(
      "select value from settings where organization_id = $1 and key = 'notification_config' limit 1",
      [orgId],
    );
    if (!rows[0]?.value) return defaultOrgNotificationConfig();
    return normalizeOrgConfig(JSON.parse(rows[0].value));
  } catch (err) {
    console.warn('[notifications] could not read notification_config:', err instanceof Error ? err.message : err);
    return defaultOrgNotificationConfig();
  }
}

export async function getUserPreferences(orgId: string, userId: string): Promise<NotificationPreferences> {
  try {
    const { rows } = await query<{ value: string | null }>(
      'select value from settings where organization_id = $1 and key = $2 limit 1',
      [orgId, PREF_KEY_PREFIX + userId],
    );
    if (!rows[0]?.value) return defaultPreferences();
    return normalizePreferences(JSON.parse(rows[0].value));
  } catch {
    return defaultPreferences();
  }
}

/** Bulk-read prefs in one query (org-wide sends to many recipients). */
export async function getUserPreferencesBulk(
  orgId: string,
  userIds: string[],
): Promise<Map<string, NotificationPreferences>> {
  const result = new Map<string, NotificationPreferences>();
  if (userIds.length === 0) return result;
  const keys = userIds.map((id) => PREF_KEY_PREFIX + id);
  const { rows } = await query<{ key: string; value: string | null }>(
    'select key, value from settings where organization_id = $1 and key = any($2::text[])',
    [orgId, keys],
  );
  for (const row of rows) {
    const userId = row.key.slice(PREF_KEY_PREFIX.length);
    try {
      result.set(userId, normalizePreferences(row.value ? JSON.parse(row.value) : null));
    } catch {
      result.set(userId, defaultPreferences());
    }
  }
  return result;
}

export async function saveUserPreferences(
  orgId: string,
  userId: string,
  prefs: NotificationPreferences,
): Promise<NotificationPreferences> {
  await query(
    `insert into settings (organization_id, key, value)
     values ($1, $2, $3)
     on conflict (organization_id, key) do update set value = excluded.value`,
    [orgId, PREF_KEY_PREFIX + userId, JSON.stringify(prefs)],
  );
  publishToUser(userId, 'prefs', { prefs });
  return prefs;
}

// ── SSE hub ─────────────────────────────────────────────────────────────────
interface StreamClient {
  res: Response;
  heartbeat: ReturnType<typeof setInterval>;
  /** Hard lifetime: forces periodic re-authentication (token revocation/TTL). */
  lifetime: ReturnType<typeof setTimeout>;
  closed: boolean;
}

const streams = new Map<string, StreamClient[]>();
const MAX_STREAMS_PER_USER = 5;
const HEARTBEAT_MS = 25_000;
/** Reconnect at least every 20 minutes so revoked/expired tokens stop receiving. */
const STREAM_MAX_LIFETIME_MS = 20 * 60 * 1000;

function writeEvent(res: Response, event: string, data: unknown): void {
  try {
    res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  } catch {
    /* client vanished mid-write; the close handler cleans up */
  }
}

/**
 * Attach an authenticated SSE response for one user. Returns a cleanup function
 * (also wired to the response 'close' event). Caps concurrent streams per user
 * so a stuck reconnect loop cannot exhaust server memory.
 */
export function attachNotificationStream(userId: string, res: Response): () => void {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  // Disable proxy buffering (Caddy/nginx) so events are delivered immediately.
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof (res as unknown as { flushHeaders?: () => void }).flushHeaders === 'function') {
    (res as unknown as { flushHeaders: () => void }).flushHeaders();
  }
  res.write('retry: 5000\n\n');

  const existing = streams.get(userId) ?? [];
  while (existing.length >= MAX_STREAMS_PER_USER) {
    const oldest = existing.shift();
    if (oldest) {
      oldest.closed = true;
      clearInterval(oldest.heartbeat);
      clearTimeout(oldest.lifetime);
      try { oldest.res.end(); } catch { /* already gone */ }
    }
  }

  // Assigned below; the lifetime timer needs a reference to it.
  let cleanup: () => void = () => {};

  const client: StreamClient = {
    res,
    closed: false,
    heartbeat: setInterval(() => {
      if (client.closed) return;
      try { res.write(': keepalive\n\n'); } catch { /* ignore */ }
    }, HEARTBEAT_MS),
    lifetime: setTimeout(() => {
      // Graceful expiry: the client reconnects immediately with a fresh token
      // so a revoked/expired session cannot keep receiving forever.
      try { res.end(); } catch { /* already gone */ }
      cleanup();
    }, STREAM_MAX_LIFETIME_MS),
  };
  client.heartbeat.unref?.();
  client.lifetime.unref?.();
  existing.push(client);
  streams.set(userId, existing);

  cleanup = () => {
    if (client.closed) return;
    client.closed = true;
    clearInterval(client.heartbeat);
    clearTimeout(client.lifetime);
    const list = streams.get(userId);
    if (!list) return;
    const index = list.indexOf(client);
    if (index >= 0) list.splice(index, 1);
    if (list.length === 0) streams.delete(userId);
  };
  res.on('close', cleanup);
  res.on('error', cleanup);
  return cleanup;
}

export function publishToUser(userId: string, event: string, data: unknown): void {
  const clients = streams.get(userId);
  if (!clients || clients.length === 0) return;
  for (const client of clients) {
    if (client.closed) continue;
    writeEvent(client.res, event, data);
  }
}

export function publishUnreadCount(userId: string, count: number): void {
  publishToUser(userId, 'unread', { unreadCount: count });
}

export function publishRemoved(userId: string, id: string): void {
  publishToUser(userId, 'removed', { id });
}

/** The user's inbox was bulk-cleared (all rows or all of their own). */
export function publishCleared(userId: string, scope: 'mine' | 'organization'): void {
  publishToUser(userId, 'cleared', { scope });
}

/** Count of open streams (health/diagnostics + tests). */
export function activeStreamCount(): number {
  let total = 0;
  for (const clients of streams.values()) total += clients.length;
  return total;
}

/** Close every stream during graceful shutdown (server.close would wait forever). */
export function closeAllNotificationStreams(): void {
  for (const clients of streams.values()) {
    for (const client of clients) {
      client.closed = true;
      clearInterval(client.heartbeat);
      try { client.res.end(); } catch { /* already gone */ }
    }
  }
  streams.clear();
}

// ── counts ──────────────────────────────────────────────────────────────────
function mutedClause(startIndex: number, muted: string[]): { sql: string; params: string[] } {
  if (muted.length === 0) return { sql: '', params: [] };
  return {
    sql: ' and not (n.type = any($' + startIndex + '::text[]))',
    params: muted,
  };
}

export async function getVisibleUnreadCount(orgId: string, userId: string): Promise<number> {
  const prefs = await getUserPreferences(orgId, userId);
  const clause = mutedClause(3, prefs.mutedTypes);
  // The type list is ONE array parameter — spreading it would bind each type as
  // a scalar and PostgreSQL would reject the ::text[] cast with 22P02.
  const params: unknown[] = [orgId, userId];
  if (clause.params.length > 0) params.push(clause.params);
  const { rows } = await query<{ count: number }>(
    `select count(*)::int as count from notifications n
      where n.organization_id = $1 and n.user_id = $2 and n.is_read = false${clause.sql}`,
    params,
  );
  return rows[0]?.count ?? 0;
}

export async function getVisibleCounts(
  orgId: string,
  userId: string,
): Promise<{ total: number; unread: number; byType: Record<string, number>; unreadByType: Record<string, number> }> {
  const prefs = await getUserPreferences(orgId, userId);
  const clause = mutedClause(3, prefs.mutedTypes);
  const params: unknown[] = [orgId, userId];
  if (clause.params.length > 0) params.push(clause.params);
  const { rows } = await query<{ type: string; total: number; unread: number }>(
    `select n.type, count(*)::int as total,
            count(*) filter (where n.is_read = false)::int as unread
       from notifications n
      where n.organization_id = $1 and n.user_id = $2${clause.sql}
      group by n.type`,
    params,
  );
  const byType: Record<string, number> = {};
  const unreadByType: Record<string, number> = {};
  let total = 0;
  let unread = 0;
  for (const row of rows) {
    byType[row.type] = row.total;
    unreadByType[row.type] = row.unread;
    total += row.total;
    unread += row.unread;
  }
  return { total, unread, byType, unreadByType };
}

/** Recount and push the fresh unread badge to every open stream of a user. */
export async function publishUnreadForUser(orgId: string, userId: string): Promise<number> {
  const count = await getVisibleUnreadCount(orgId, userId);
  publishUnreadCount(userId, count);
  return count;
}

// ── create (single write path) ──────────────────────────────────────────────
export interface CreateNotificationsInput {
  orgId: string;
  userIds: string[];
  type: NotificationType;
  title: string;
  message?: string | null;
  priority?: NotificationPriority;
  referenceId?: string | null;
  referenceType?: string | null;
  actionUrl?: string | null;
  metadata?: Record<string, unknown> | null;
  /** Event-specific dedupe key; the unique index adds org + user. */
  dedupeKey?: string | null;
  /** Automatic events respect the org type toggles; admin sends do not. */
  respectOrgConfig?: boolean;
}

export interface CreateNotificationsResult {
  rows: NotificationRow[];
  skippedByConfig: boolean;
}

export async function createNotificationBatch(
  input: CreateNotificationsInput,
): Promise<CreateNotificationsResult> {
  const orgConfig = await getOrgNotificationConfig(input.orgId);
  const respectOrgConfig = input.respectOrgConfig !== false;
  if (respectOrgConfig && !isTypeEnabled(orgConfig, input.type)) {
    return { rows: [], skippedByConfig: true };
  }
  const userIds = Array.from(new Set(input.userIds.filter(Boolean)));
  if (userIds.length === 0) return { rows: [], skippedByConfig: false };

  const priority: NotificationPriority = input.priority ?? 'NORMAL';
  const { rows } = await query<NotificationRow>(
    `insert into notifications
       (organization_id, user_id, type, title, message, priority,
        reference_id, reference_type, action_url, metadata, dedupe_key)
     select $1, recipient, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11
       from unnest($2::uuid[]) as recipient
     on conflict (organization_id, user_id, dedupe_key) where dedupe_key is not null do nothing
     returning ${NOTIFICATION_COLUMNS}`,
    [
      input.orgId,
      userIds,
      input.type,
      input.title,
      input.message ?? null,
      priority,
      input.referenceId ?? null,
      input.referenceType ?? null,
      input.actionUrl ?? null,
      input.metadata ? JSON.stringify(input.metadata) : null,
      input.dedupeKey ?? null,
    ],
  );

  if (rows.length > 0) {
    // Live delivery must not make the write path slow or fragile: one bulk
    // prefs read + one clock read, then a synchronous fan-out to local streams.
    const prefsByUser = await getUserPreferencesBulk(input.orgId, rows.map((row) => String(row.user_id)));
    const timezone = await getOrgTimeZone(input.orgId);
    const minutesOfDay = timePartsInTimeZone(new Date(), timezone).minutes;
    for (const row of rows) {
      const userId = String(row.user_id);
      const prefs = prefsByUser.get(userId) ?? defaultPreferences();
      const muted = prefs.mutedTypes.includes(input.type);
      const effectiveQuietHours = resolveQuietHours(prefs, orgConfig);
      const silent = muted || shouldSilence(priority, effectiveQuietHours, minutesOfDay);
      publishToUser(userId, 'notification', { notification: row, muted, silent });
    }
  }
  return { rows, skippedByConfig: false };
}

// ── announcement fan-out (server-side) ─────────────────────────────────────
export interface AnnouncementForNotification {
  id: string;
  title: string;
  content: string;
  priority?: string | null;
  target_roles?: string[] | null;
  author_id?: string | null;
}

/**
 * Create ANNOUNCEMENT notifications for every active profile in the target
 * roles (excluding the author). Called from the announcements create hook so
 * delivery never depends on the author's browser tab being open.
 */
export async function notifyAnnouncement(
  orgId: string,
  announcement: AnnouncementForNotification,
): Promise<number> {
  try {
    const targetRoles = Array.isArray(announcement.target_roles) ? announcement.target_roles : null;
    const params: unknown[] = [orgId, announcement.author_id ?? null];
    let roleFilter = '';
    if (targetRoles && targetRoles.length > 0) {
      params.push(targetRoles);
      roleFilter = ' and role = any($' + params.length + '::text[])';
    }
    const { rows } = await query<{ id: string }>(
      `select id from profiles
        where organization_id = $1 and status = 'ACTIVE'
          and ($2::uuid is null or id <> $2::uuid)${roleFilter}`,
      params,
    );
    if (rows.length === 0) return 0;
    const priority: NotificationPriority =
      announcement.priority === 'URGENT' || announcement.priority === 'HIGH'
        ? announcement.priority
        : announcement.priority === 'LOW' ? 'LOW' : 'NORMAL';
    const trimmedContent = announcement.content.length > 200
      ? announcement.content.slice(0, 200).trimEnd() + '…'
      : announcement.content;
    const result = await createNotificationBatch({
      orgId,
      userIds: rows.map((row) => row.id),
      type: 'ANNOUNCEMENT',
      title: announcement.title,
      message: trimmedContent,
      priority,
      referenceId: announcement.id,
      referenceType: 'announcements',
      actionUrl: 'announcements',
      dedupeKey: buildDedupeKey('announcement', announcement.id),
      respectOrgConfig: true,
    });
    return result.rows.length;
  } catch (err) {
    // Best-effort: the announcement itself is already stored and must stay
    // available even if the notification fan-out hits a transient error.
    console.warn('[notifications] announcement fan-out failed:', err instanceof Error ? err.message : err);
    return 0;
  }
}

// ── admin stats ─────────────────────────────────────────────────────────────
export interface NotificationStats {
  total: number;
  unread: number;
  today: number;
  last7d: Array<{ date: string; count: number }>;
  byType: Record<string, number>;
  recipients: number;
}

export async function getNotificationStats(orgId: string): Promise<NotificationStats> {
  // "today" and the 7-day chart are calendar days in the ORGANIZATION's
  // timezone, not UTC or the server's local zone (a 01:00 +05:30 event belongs
  // to today, not yesterday).
  const tz = await getOrgTimeZone(orgId);
  const { rows: totals } = await query<{ total: number; unread: number; today: number; recipients: number }>(
    `select count(*)::int as total,
            count(*) filter (where is_read = false)::int as unread,
            count(*) filter (
              where created >= date_trunc('day', now() at time zone $2) at time zone $2
            )::int as today,
            count(distinct user_id)::int as recipients
       from notifications where organization_id = $1`,
    [orgId, tz],
  );
  const { rows: byTypeRows } = await query<{ type: string; count: number }>(
    'select type, count(*)::int as count from notifications where organization_id = $1 group by type',
    [orgId],
  );
  const { rows: daily } = await query<{ date: string; count: number }>(
    `select to_char(d.day, 'YYYY-MM-DD') as date, coalesce(c.count, 0)::int as count
       from generate_series(
              (date_trunc('day', now() at time zone $2) - interval '6 days')::date,
              (date_trunc('day', now() at time zone $2))::date,
              interval '1 day'
            ) as d(day)
       left join (
         select date_trunc('day', created at time zone $2)::date as day, count(*)::int as count
           from notifications
          where organization_id = $1
            and created >= (date_trunc('day', now() at time zone $2) - interval '6 days') at time zone $2
          group by 1
       ) c on c.day = d.day::date
      order by d.day`,
    [orgId, tz],
  );
  const byType: Record<string, number> = {};
  for (const row of byTypeRows) byType[row.type] = row.count;
  return {
    total: totals[0]?.total ?? 0,
    unread: totals[0]?.unread ?? 0,
    today: totals[0]?.today ?? 0,
    recipients: totals[0]?.recipients ?? 0,
    last7d: daily,
    byType,
  };
}

// ── retention ───────────────────────────────────────────────────────────────
type Executor = (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }>;
const PRUNE_BATCH_SIZE = 50_000;
const PRUNE_MAX_BATCHES = 10;

/**
 * Delete notifications older than NOTIFICATION_RETENTION_DAYS.
 * Batched so a large backlog never takes a long table lock. The executor is
 * injectable for unit tests (no database needed).
 */
export async function pruneNotifications(
  execute: Executor = (sql, params) => query(sql, params),
  days: number = env.notificationRetentionDays,
): Promise<{ deleted: number; disabled: boolean }> {
  if (!Number.isFinite(days) || days <= 0) return { deleted: 0, disabled: true };
  let deleted = 0;
  for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch++) {
    const result = await execute(
      `delete from notifications
        where id in (
          select id from notifications
           where created < now() - ($1::int * interval '1 day')
           limit ${PRUNE_BATCH_SIZE}
        )`,
      [Math.floor(days)],
    );
    const rowCount = result.rowCount ?? 0;
    deleted += rowCount;
    if (rowCount < PRUNE_BATCH_SIZE) break;
  }
  if (deleted > 0) {
    console.log('[notifications] retention prune removed ' + deleted + ' row(s) older than ' + days + ' days');
  }
  return { deleted, disabled: false };
}

// Re-exported for event sources (keeps their imports to one module).
export {
  DEFAULT_ENABLED_TYPES,
  buildDedupeKey,
  formatNotificationDate,
  isTypeEnabled,
  normalizeOrgConfig,
  type NotificationPreferences,
  type NotificationPriority,
  type NotificationType,
  type OrgNotificationConfig,
};
