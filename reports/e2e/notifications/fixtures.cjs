'use strict';
/**
 * Fixture helpers for the notification E2E suite. All writes are prefixed and
 * cleaned up by lib.cleanupPrefix() in finally.
 */
const L = require('./lib.cjs');

const P = L.PREFIX;

function title(tag) { return P + tag; }

/** Create a single notification via the ADMIN API. */
async function makeNotification(opts = {}) {
  const as = opts.as || 'ADMIN';
  const body = {
    user_id: opts.userId || L.userId(opts.to || 'EMPLOYEE'),
    type: opts.type || 'SYSTEM',
    title: opts.title || title('notif-' + Math.random().toString(36).slice(2, 8)),
    message: opts.message !== undefined ? opts.message : 'E2E fixture message',
    priority: opts.priority || 'NORMAL',
  };
  if (opts.action_url !== undefined) body.action_url = opts.action_url;
  if (opts.metadata !== undefined) body.metadata = opts.metadata;
  const res = await L.api('/api/notifications', { method: 'POST', as, body });
  return res;
}

/** Create a bulk notification; returns the raw API response. */
async function bulkNotification(userIds, opts = {}) {
  const body = {
    userIds,
    type: opts.type || 'SYSTEM',
    title: opts.title || title('bulk-' + Math.random().toString(36).slice(2, 8)),
    message: opts.message !== undefined ? opts.message : 'E2E bulk message',
    priority: opts.priority || 'NORMAL',
  };
  if (opts.action_url !== undefined) body.action_url = opts.action_url;
  return L.api('/api/notifications/bulk', { method: 'POST', as: opts.as || 'ADMIN', body });
}

/** GET list for a user with query string object. */
async function list(user, query = {}) {
  const qs = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(String(v)))
    .join('&');
  return L.api('/api/notifications' + (qs ? '?' + qs : ''), { as: user });
}
async function unreadCount(user) { return L.api('/api/notifications/unread-count', { as: user }); }
async function counts(user) { return L.api('/api/notifications/counts', { as: user }); }
async function stats(user) { return L.api('/api/notifications/stats', { as: user }); }

async function markRead(user, id, isRead) {
  return L.api('/api/notifications/' + encodeURIComponent(id), { method: 'PATCH', as: user, body: { is_read: isRead } });
}
async function readAll(user) { return L.api('/api/notifications/read-all', { method: 'POST', as: user }); }
async function del(user, id) { return L.api('/api/notifications/' + encodeURIComponent(id), { method: 'DELETE', as: user }); }

const DEFAULT_PREFS = { mutedTypes: [], quietHours: null, toasts: true };
async function getPrefs(user) { return L.api('/api/notifications/preferences', { as: user }); }
async function putPrefs(user, prefs) { return L.api('/api/notifications/preferences', { method: 'PUT', as: user, body: prefs }); }
async function resetPrefs(user) { return putPrefs(user, { mutedTypes: [], quietHours: null, toasts: true }); }

/** DB helpers scoped to the run prefix. */
const dbCount = L.dbCount;
const dbVal = L.dbVal;

function dbByTitle(tag, extra = '') {
  return L.dbRows("select id, user_id, type, title, is_read, coalesce(read_at::text,''), priority, coalesce(action_url,''), coalesce(dedupe_key,'') from notifications where title like " + L.q(P + tag + '%') + (extra ? ' and ' + extra : '') + ' order by created desc');
}
function dbCountTitle(tag, extra = '') { return L.dbCount('notifications', 'title like ' + L.q(P + tag + '%') + (extra ? ' and ' + extra : '')); }
function dbUnread(user) { return L.dbCount('notifications', "user_id = " + L.q(L.userId(user)) + ' and is_read = false'); }

/** Fill a user's inbox with N fixtures for pagination tests. */
async function seedInbox(user, n, tag = 'seed') {
  const ids = [];
  for (let i = 0; i < n; i++) {
    const r = await makeNotification({ to: user, title: title(tag + '-' + String(i).padStart(3, '0')), type: 'LEAVE' });
    if (r.status === 201) ids.push(r.body.data.id);
    await L.sleep(8);
  }
  return ids;
}

module.exports = {
  P, title, makeNotification, bulkNotification, list, unreadCount, counts, stats,
  markRead, readAll, del, DEFAULT_PREFS, getPrefs, putPrefs, resetPrefs,
  dbCount, dbVal, dbByTitle, dbCountTitle, dbUnread, seedInbox,
};
