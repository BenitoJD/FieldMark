import { Router } from 'express';
import { query, getOrgId } from '../db';
import { requireAuth, requireRole, ADMIN_OR_HR } from '../auth';
import { asyncHandler, badRequest, forbidden, notFound, orgTodayKey, textField } from '../util';
import { buildDedupeKey, createNotificationBatch } from '../notifications';

const router = Router();
router.use(requireAuth);

const LEAVE_STATUSES = ['PENDING_MANAGER', 'PENDING_HR', 'APPROVED', 'REJECTED', 'CANCELLED'];
const DEFAULT_LEAVE_TYPES = ['ANNUAL', 'CASUAL', 'SICK', 'MATERNITY', 'PATERNITY', 'EARNED', 'UNPAID'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Validate a real YYYY-MM-DD calendar date and return it unchanged. */
function leaveDate(value: unknown, field: string): string {
  const date = textField(value, field, { required: true, max: 10 });
  if (!date || !DATE_RE.test(date)) throw badRequest(field + ' must be formatted YYYY-MM-DD');
  const parsed = new Date(date + 'T00:00:00Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw badRequest(field + ' is not a valid calendar date');
  }
  return date;
}

/** Leave types configured for the organisation (seed defaults as fallback). */
async function allowedLeaveTypes(orgId: string): Promise<string[]> {
  try {
    const { rows } = await query(
      "select value from settings where organization_id = $1 and key = 'leave_types' limit 1",
      [orgId],
    );
    const parsed = rows[0]?.value ? JSON.parse(rows[0].value) : null;
    if (Array.isArray(parsed)) {
      const ids = parsed
        .map((t: any) => String(t?.id ?? t?.value ?? t ?? '').trim())
        .filter(Boolean);
      if (ids.length > 0) return ids;
    }
  } catch { /* malformed setting: fall back to the seed list */ }
  return DEFAULT_LEAVE_TYPES;
}

/** total_days must be positive, sane and in half-day increments (client step=0.5). */
function validateTotalDays(value: unknown, field = 'total_days'): number {
  const days = Number(value);
  if (!Number.isFinite(days) || days <= 0 || days > 366) {
    throw badRequest(field + ' must be a positive number (max 366)');
  }
  if (!Number.isInteger(days * 2)) {
    throw badRequest(field + ' must be in half-day increments (e.g. 1, 1.5)');
  }
  return days;
}

const READABLE = `id, organization_id, employee_id, employee_name, line_manager_id, to_char(applied_date, 'YYYY-MM-DD') as applied_date,
                  to_char(start_date, 'YYYY-MM-DD') as start_date, to_char(end_date, 'YYYY-MM-DD') as end_date, total_days, type, reason, status, manager_remarks,
                  approver_remarks, decided_by, decided_by_name, decided_at, created, updated`;

/**
 * In-app leave notifications through the shared notification domain (org type
 * toggles, dedupe keys, live events). Delivery is best-effort — a notification
 * failure must never fail the leave request itself.
 */
async function notifyLeave(
  orgId: string,
  userId: string | null | undefined,
  title: string,
  message: string,
  leaveId: string,
  dedupeKey: string | null = null,
): Promise<void> {
  if (!userId) return;
  try {
    await createNotificationBatch({
      orgId,
      userIds: [userId],
      type: 'LEAVE',
      title,
      message,
      referenceType: 'leave',
      referenceId: String(leaveId),
      // Deep-link the bell/center row to the Leave page (approvers and the
      // requester both land where they can act on the request).
      actionUrl: 'leave',
      dedupeKey,
    });
  } catch (err) {
    console.warn('[leaves] notification failed:', err);
  }
}

/** Notify the approver(s) when a request enters the approval chain. */
async function notifyLeaveApprovers(
  orgId: string,
  actorId: string,
  subject: { id: string; name: string; lineManagerId: string | null },
  status: string,
  leave: any,
  type: string,
): Promise<void> {
  const summary = `${subject.name || 'An employee'} applied for ${type} leave from ${leave.start_date} to ${leave.end_date} (${leave.total_days} day(s)).`;
  if (status === 'PENDING_MANAGER' && subject.lineManagerId) {
    await notifyLeave(
      orgId, subject.lineManagerId, 'Leave request awaiting your review', summary, leave.id,
      buildDedupeKey('leave-pending', leave.id, 'manager'),
    );
    return;
  }
  if (status === 'PENDING_HR') {
    const { rows } = await query(
      `select id from profiles where organization_id = $1 and status = 'ACTIVE'
         and role in ('ADMIN', 'HR') and id <> $2`,
      [orgId, actorId],
    );
    for (const approver of rows) {
      await notifyLeave(
        orgId, approver.id, 'Leave request awaiting HR verification', summary, leave.id,
        buildDedupeKey('leave-pending', leave.id, 'hr'),
      );
    }
  }
}

/**
 * GET /api/leaves
 * Scope: ADMIN/HR = org-wide; MANAGER/TEAM_LEAD/MANAGEMENT = directs + own;
 * EMPLOYEE = own. Filters: ?employeeId=&status=&since=&until=
 */
router.get('/', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const params: unknown[] = [orgId];
  let where = 'l.organization_id = $1';

  if (!ADMIN_OR_HR.includes(user.role)) {
    params.push(user.id);
    const meIdx = params.length;
    // leaves.employee_id holds the PROFILE UUID (what the app matches on).
    if (['MANAGER', 'TEAM_LEAD', 'MANAGEMENT'].includes(user.role)) {
      // One parameter used against both text and uuid columns needs explicit casts.
      where += ` and (l.employee_id = $${meIdx}::text
        or l.employee_id in (select id::text from profiles where line_manager_id = $${meIdx}::uuid
                             or team_id = (select team_id from profiles where id = $${meIdx}::uuid)))`;
    } else {
      where += ` and l.employee_id = $${meIdx}`;
    }
  }

  if (req.query.employeeId) {
    // Accept a profile id (UUID, what the app uses) or a GW employee code.
    params.push(req.query.employeeId);
    const n = params.length;
    where += ` and (l.employee_id = $${n} or l.employee_id in (select id::text from profiles where employee_id = $${n}))`;
  }
  if (req.query.status) {
    // "ALL" means "do not filter" (what a client naturally sends for the
    // combined history). Treating it as a literal status silently returned an
    // EMPTY list, which reads as "no leave requests" instead of an error.
    const requestedStatus = String(req.query.status).trim().toUpperCase();
    if (requestedStatus !== 'ALL') {
      if (!LEAVE_STATUSES.includes(requestedStatus)) {
        throw badRequest('status must be ALL or one of: ' + LEAVE_STATUSES.join(', '));
      }
      params.push(requestedStatus);
      where += ` and l.status = $${params.length}`;
    }
  }
  if (req.query.since) {
    params.push(req.query.since);
    where += ` and l.start_date >= $${params.length}`;
  }
  if (req.query.until) {
    params.push(req.query.until);
    where += ` and l.end_date <= $${params.length}`;
  }

  const { rows } = await query(
    `select ${READABLE} from leaves l where ${where} order by l.created desc limit 10000`,
    params,
  );
  res.json({ data: rows });
}));

/**
 * POST /api/leaves — apply. Any authenticated user for themselves;
 * ADMIN/HR may file on behalf of someone (employee_id in body).
 */
router.post('/', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const b = req.body ?? {};

  // Resolve the subject. leaves.employee_id stores the PROFILE UUID — the
  // app matches requests against user.id; the GW code is a display ID.
  // ADMIN/HR filing on behalf of a colleague pass the profile id or the code.
  const isOnBehalf = !!b.employee_id && ADMIN_OR_HR.includes(user.role);
  let subject = {
    id: user.id,
    name: user.name ?? '',
    department: user.department ?? null,
    lineManagerId: user.lineManagerId as string | null,
  };
  if (isOnBehalf) {
    const { rows: subjectRows } = await query(
      `select id, name, department, line_manager_id from profiles
       where organization_id = $1 and (id::text = $2 or employee_id = $2) limit 1`,
      [orgId, String(b.employee_id)],
    );
    if (!subjectRows[0]) throw badRequest('Employee not found');
    subject = {
      id: subjectRows[0].id,
      name: subjectRows[0].name ?? '',
      department: subjectRows[0].department ?? null,
      lineManagerId: subjectRows[0].line_manager_id ?? (b.line_manager_id ?? null),
    };
  }

  if (!b.start_date || !b.end_date || !b.type) {
    throw badRequest('start_date, end_date and type are required');
  }
  const startDate = leaveDate(b.start_date, 'start_date');
  const endDate = leaveDate(b.end_date, 'end_date');
  if (endDate < startDate) {
    throw badRequest('end_date cannot be before start_date');
  }
  // Past-dated requests are rejected in the ORGANISATION's timezone (Asia/Kolkata
  // for Grace Wood): a UTC "today" is a day behind for early-morning submissions.
  const today = await orgTodayKey(orgId);
  if (startDate < today) {
    throw badRequest('start_date cannot be in the past — the earliest allowed date is ' + today);
  }
  const leaveTypes = await allowedLeaveTypes(orgId);
  const leaveType = textField(b.type, 'type', { required: true, max: 60 })!;
  if (!leaveTypes.includes(leaveType)) {
    throw badRequest('type must be one of: ' + leaveTypes.join(', '));
  }
  // A bogus total_days would corrupt leave balances downstream; enforce sane,
  // half-day granularity values (the client's admin form uses step=0.5).
  const computedDays = Math.round(
    (Date.parse(endDate + 'T00:00:00Z') - Date.parse(startDate + 'T00:00:00Z')) / 86400000
  ) + 1;
  // total_days is the quota ledger the balance endpoint sums, so a client value
  // that disagrees with the actual date range (e.g. 0.5 days for a 31-day
  // absence) must be rejected, not stored.
  const totalDays = validateTotalDays(computedDays);
  if (b.total_days !== undefined && b.total_days !== null) {
    const requested = validateTotalDays(b.total_days);
    const halfOfSingleDay = computedDays === 1 && requested === 0.5;
    if (requested !== totalDays && !halfOfSingleDay) {
      throw badRequest('total_days must match the start_date/end_date range');
    }
    if (halfOfSingleDay) {
      throw badRequest('total_days must match the start_date/end_date range');
    }
  }
  const reason = textField(b.reason, 'reason', { max: 1000 });
  // Admin "Create Leave" sends approver_remarks; the generic create path used to
  // silently drop it so the HR view showed an empty remarks field. Persist it.
  const approverRemarks = textField(b.approver_remarks, 'approver_remarks', { max: 1000 });
  const managerRemarks = textField(b.manager_remarks, 'manager_remarks', { max: 1000 });

  // Initial status: per-department workflow decides whether HR or the line
  // manager approves first; fall back to PENDING_HR without a manager.
  let status = 'PENDING_MANAGER';
  if (ADMIN_OR_HR.includes(user.role) && b.status) {
    const requested = String(b.status);
    if (!LEAVE_STATUSES.includes(requested)) {
      throw badRequest('status must be one of: ' + LEAVE_STATUSES.join(', '));
    }
    status = requested;
  } else if (!subject.lineManagerId) {
    status = 'PENDING_HR';
  } else {
    const wf = await query(
      `select value from settings where organization_id = $1 and key = 'workflows' limit 1`,
      [orgId],
    );
    const workflows = wf.rows[0]?.value ? JSON.parse(wf.rows[0].value) : null;
    if (Array.isArray(workflows)) {
      const match = workflows.find((w: any) => w.department === subject.department);
      if (match?.approverRole === 'HR' || match?.approverRole === 'ADMIN') status = 'PENDING_HR';
    }
  }

  const stamps = ['APPROVED', 'REJECTED'].includes(status)
    ? { decided_by: user.id, decided_by_name: user.name ?? '', decided_at: new Date().toISOString() }
    : {};
  // applied_date defaults to TODAY in the organization's timezone (a UTC date
  // would be a day behind for late-night / early-morning submissions).
  const appliedDate = b.applied_date ? leaveDate(b.applied_date, 'applied_date') : await orgTodayKey(orgId);
  const { rows } = await query(
    `insert into leaves
       (organization_id, employee_id, employee_name, line_manager_id, applied_date,
        start_date, end_date, total_days, type, reason, status, manager_remarks, approver_remarks,
        decided_by, decided_by_name, decided_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     returning ${READABLE}`,
    [
      orgId, subject.id, subject.name, subject.lineManagerId ?? null,
      appliedDate,
      startDate, endDate, totalDays, leaveType,
      reason, status, managerRemarks, approverRemarks,
      stamps.decided_by ?? null, stamps.decided_by_name ?? null, stamps.decided_at ?? null,
    ],
  );
  const created = rows[0];
  // In-app notifications: the approver is told a request is waiting; an
  // ADMIN/HR filing a pre-decided request notifies the requester.
  if (['PENDING_MANAGER', 'PENDING_HR'].includes(status)) {
    await notifyLeaveApprovers(orgId, user.id, subject, status, created, leaveType);
  } else if (['APPROVED', 'REJECTED'].includes(status) && subject.id !== user.id) {
    await notifyLeave(
      orgId,
      subject.id,
      'Leave request ' + String(status).toLowerCase(),
      'Your ' + leaveType + ' leave from ' + created.start_date + ' to ' + created.end_date +
        ' was ' + String(status).toLowerCase() + ' by ' + (user.name ?? 'your approver') + '.',
      created.id,
      buildDedupeKey('leave-decision', created.id, status),
    );
  }
  res.status(201).json({ data: created });
}));

/**
 * PATCH /api/leaves/:id — status transitions + remarks.
 * PENDING_MANAGER → (manager/lead/management) → PENDING_HR
 * PENDING_HR → (ADMIN/HR) → APPROVED | REJECTED
 * HR/ADMIN cannot approve their own request (mirrors upstream migration 0053).
 */
router.patch('/:id', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();
  const b = req.body ?? {};

  const { rows: current } = await query(
    `select ${READABLE} from leaves l where id = $1 and organization_id = $2 limit 1`,
    [req.params.id, orgId],
  );
  const leave = current[0];
  if (!leave) throw notFound('Leave request not found');

  // Plain field edit (ADMIN/HR corrections only). A non-privileged caller is
  // an authorization failure (403), not a malformed request (400).
  if (b.employee_id !== undefined || b.start_date !== undefined || b.end_date !== undefined || b.type !== undefined) {
    if (!ADMIN_OR_HR.includes(user.role)) throw forbidden('Only ADMIN/HR can edit leave details');
    const values: Record<string, unknown> = {};
    for (const col of ['employee_id', 'employee_name', 'start_date', 'end_date', 'total_days', 'type', 'reason', 'status', 'manager_remarks', 'approver_remarks']) {
      if (b[col] !== undefined && b[col] !== null) values[col] = b[col];
    }
    if (values.start_date !== undefined) values.start_date = leaveDate(values.start_date, 'start_date');
    if (values.end_date !== undefined) values.end_date = leaveDate(values.end_date, 'end_date');
    const nextStart = String(values.start_date ?? leave.start_date);
    const nextEnd = String(values.end_date ?? leave.end_date);
    if (nextEnd < nextStart) throw badRequest('end_date cannot be before start_date');
    if (values.type !== undefined) {
      const leaveTypes = await allowedLeaveTypes(orgId);
      const type = textField(values.type, 'type', { required: true, max: 60 })!;
      if (!leaveTypes.includes(type)) throw badRequest('type must be one of: ' + leaveTypes.join(', '));
      values.type = type;
    }
    if (values.total_days !== undefined) values.total_days = validateTotalDays(values.total_days);
    if (values.reason !== undefined) values.reason = textField(values.reason, 'reason', { max: 1000 });
    if (values.manager_remarks !== undefined) values.manager_remarks = textField(values.manager_remarks, 'manager_remarks', { max: 1000 });
    if (values.approver_remarks !== undefined) values.approver_remarks = textField(values.approver_remarks, 'approver_remarks', { max: 1000 });
    if (values.status !== undefined) {
      const next = String(values.status);
      if (!LEAVE_STATUSES.includes(next)) throw badRequest('status must be one of: ' + LEAVE_STATUSES.join(', '));
      values.status = next;
    }
    const keys = Object.keys(values);
    if (keys.length === 0) throw badRequest('Empty payload');
    const setSql = keys.map((k, i) => `${k} = $${i + 3}`).join(', ');
    const { rows } = await query(
      `update leaves set ${setSql} where id = $1 and organization_id = $2 returning ${READABLE}`,
      [req.params.id, orgId, ...keys.map(k => values[k])],
    );
    return res.json({ data: rows[0] });
  }

  // Status transition
  const nextStatus = b.status as string | undefined;
  if (!nextStatus) throw badRequest('status is required');
  if (!['APPROVED', 'REJECTED', 'PENDING_HR', 'CANCELLED', 'PENDING_MANAGER'].includes(nextStatus)) {
    throw badRequest('Invalid status');
  }

  const isHrAdmin = ADMIN_OR_HR.includes(user.role);
  const isManagerial = ['MANAGER', 'TEAM_LEAD', 'MANAGEMENT'].includes(user.role);
  const isOwnRequest = leave.employee_id === user.id;

  // Cancelling one's own request is only valid while it is still undecided.
  // The UI only offers Cancel on pending rows; the API used to allow an
  // employee to cancel an already-APPROVED leave (silently freeing balance and
  // rewriting history) by calling the endpoint directly.
  if (nextStatus === 'CANCELLED' && isOwnRequest && !isHrAdmin &&
      !['PENDING_MANAGER', 'PENDING_HR'].includes(leave.status)) {
    throw badRequest('Only pending leave requests can be cancelled');
  }
  // Self-cancel of a not-yet-decided request is always allowed. Other decisions
  // on one's own request follow the same rule the client uses in
  // src/utils/leaveApprovers.ts (and upstream migration 0053): an HR/admin may
  // NOT decide their own request while another active HR/admin exists, but a
  // SOLE approver must be able to — otherwise their request could never be
  // decided and the "Final Verification" button would always fail.
  const isSelfCancel = nextStatus === 'CANCELLED' && isOwnRequest && !isHrAdmin;
  let soleApproverSelfDecision = false;
  if (isOwnRequest && !isSelfCancel) {
    if (!isHrAdmin) throw forbidden('You cannot decide on your own leave request');
    const waitingForBoss =
      leave.status === 'PENDING_MANAGER' &&
      !!leave.line_manager_id &&
      leave.line_manager_id !== user.id;
    if (waitingForBoss) throw badRequest('Your line manager must review this request first');
    const { rows: otherApprovers } = await query(
      `select count(*)::int as n from profiles
         where organization_id = $1 and id <> $2 and status <> 'INACTIVE'
           and role in ('ADMIN', 'HR')`,
      [orgId, user.id],
    );
    if ((otherApprovers[0]?.n ?? 0) > 0) {
      throw badRequest('Another HR or admin must verify your own leave request');
    }
    if (!['APPROVED', 'REJECTED'].includes(nextStatus)) {
      throw badRequest(`Cannot move request from ${leave.status} to ${nextStatus}`);
    }
    soleApproverSelfDecision = true;
  }

  // A plain EMPLOYEE may only ever cancel their own pending request; anything
  // else is an authorization failure, not a bad request (403, not 400).
  if (!isHrAdmin && !isManagerial && !isSelfCancel) {
    throw forbidden('Only ADMIN, HR or the employee’s line manager can decide leave requests');
  }

  const isLineManagerOfRequest =
    isManagerial && leave.status === 'PENDING_MANAGER' && leave.line_manager_id === user.id;

  const allowed =
    isSelfCancel ||
    soleApproverSelfDecision ||
    // Manager stage: the request's line manager may approve-and-forward…
    (nextStatus === 'PENDING_HR' && isLineManagerOfRequest) ||
    // …or reject outright (the UI always rendered a Reject button here).
    (nextStatus === 'REJECTED' && isLineManagerOfRequest) ||
    (['APPROVED', 'REJECTED'].includes(nextStatus) && isHrAdmin &&
      ['PENDING_HR', 'PENDING_MANAGER'].includes(leave.status)) ||
    (isHrAdmin && ['PENDING_MANAGER', 'PENDING_HR'].includes(nextStatus));

  if (!allowed) {
    // A manager acting on someone who is not their direct report is a role
    // authorization failure; an allowed actor choosing an invalid transition
    // is a state error (400).
    if (isManagerial && !isLineManagerOfRequest) {
      throw forbidden('You can only decide leave requests for your direct reports');
    }
    throw badRequest(`Cannot move request from ${leave.status} to ${nextStatus}`);
  }

  const stamps: Record<string, unknown> = { status: nextStatus };
  if (['APPROVED', 'REJECTED'].includes(nextStatus)) {
    stamps.decided_by = user.id;
    stamps.decided_by_name = user.name;
    stamps.decided_at = new Date().toISOString();
    // The frontend sends the decision text as approver_remarks (and mirrors it
    // into manager_remarks on rejection so either view shows it). Persist both
    // (length-capped like every other free-text field).
    stamps.approver_remarks = textField(
      b.approver_remarks ?? b.manager_remarks ?? b.remarks,
      'approver_remarks',
      { max: 1000 },
    );
    if (soleApproverSelfDecision && !String(stamps.approver_remarks ?? '').trim()) {
      stamps.approver_remarks = 'Self-verified — no other active HR or admin in the organization.';
    }
    if (nextStatus === 'REJECTED') {
      stamps.manager_remarks = textField(
        b.manager_remarks ?? b.approver_remarks ?? b.remarks,
        'manager_remarks',
        { max: 1000 },
      );
    } else if (b.manager_remarks !== undefined) {
      stamps.manager_remarks = textField(b.manager_remarks, 'manager_remarks', { max: 1000 });
    }
  } else {
    stamps.manager_remarks = textField(b.manager_remarks, 'manager_remarks', { max: 1000 });
  }

  const keys = Object.keys(stamps);
  const setSql = keys.map((k, i) => `${k} = $${i + 3}`).join(', ');
  const { rows } = await query(
    `update leaves set ${setSql} where id = $1 and organization_id = $2 returning ${READABLE}`,
    [req.params.id, orgId, ...keys.map(k => stamps[k])],
  );
  const updated = rows[0];

  // When the manager stage forwards a request, the next approvers (ADMIN/HR)
  // must be told — previously only a request created directly into PENDING_HR
  // notified them, so manager-approved requests silently sat with no alert.
  if (nextStatus === 'PENDING_HR' && leave.status !== 'PENDING_HR') {
    await notifyLeaveApprovers(
      orgId,
      user.id,
      {
        id: String(updated.employee_id),
        name: String(updated.employee_name ?? 'An employee'),
        lineManagerId: updated.line_manager_id ? String(updated.line_manager_id) : null,
      },
      'PENDING_HR',
      updated,
      String(updated.type),
    );
  }

  // In-app notification for the requester when their request is decided
  // (APPROVED/REJECTED), whichever stage made the decision.
  if (['APPROVED', 'REJECTED'].includes(nextStatus) && leave.employee_id !== user.id) {
    const decision = nextStatus === 'APPROVED' ? 'approved' : 'rejected';
    const remarks = String(
      (nextStatus === 'REJECTED' ? stamps.manager_remarks : stamps.approver_remarks) ?? '',
    ).trim();
    await notifyLeave(
      orgId,
      leave.employee_id,
      'Leave request ' + decision,
      'Your ' + leave.type + ' leave from ' + leave.start_date + ' to ' + leave.end_date +
        ' was ' + decision + ' by ' + (user.name ?? 'your approver') + '.' +
        (remarks ? ' Remarks: ' + remarks : ''),
      leave.id,
      buildDedupeKey('leave-decision', leave.id, nextStatus),
    );
  }

  res.json({ data: updated });
}));

/**
 * DELETE /api/leaves/:id — ADMIN/HR only.
 */
router.delete('/:id', requireRole(...ADMIN_OR_HR), asyncHandler(async (req, res) => {
  const orgId = await getOrgId();
  const { rowCount } = await query('delete from leaves where id = $1 and organization_id = $2', [req.params.id, orgId]);
  if (rowCount === 0) throw notFound('Leave request not found');
  res.json({ success: true });
}));

/**
 * GET /api/leaves/balance — quota minus approved days per balanced leave type.
 */
router.get('/balance', asyncHandler(async (req, res) => {
  const user = req.user!;
  const orgId = await getOrgId();

  const policyRow = await query(
    `select value from settings where organization_id = $1 and key = 'leave_policy' limit 1`,
    [orgId],
  );
  const parsedPolicy = policyRow.rows[0]?.value ? JSON.parse(policyRow.rows[0].value) : null;
  // The settings route accepts the JSON literal null, so guard the shape: a null
  // policy used to make this endpoint throw a TypeError (500) for every user.
  const rawPolicy =
    parsedPolicy && typeof parsedPolicy === 'object'
      ? parsedPolicy
      : { ANNUAL: 15, CASUAL: 10, SICK: 14 };
  // Stored as either a flat map or {defaults, overrides}.
  const policy = rawPolicy?.defaults ?? rawPolicy;
  const overrides: Record<string, Record<string, number>> = rawPolicy?.overrides ?? {};
  const quotaFor = rawPolicy?.defaults
    ? (overrides[user.id] ?? policy)
    : policy;

  const { rows } = await query(
    `select type, coalesce(sum(total_days), 0) as taken
     from leaves
     where organization_id = $1 and employee_id = $2 and status = 'APPROVED'
     group by type`,
    [orgId, user.id],
  );

  const balances: Record<string, { quota: number; taken: number; remaining: number }> = {};
  for (const [type, quota] of Object.entries(quotaFor)) {
    const taken = parseFloat(String(rows.find(r => r.type === type)?.taken ?? '0'));
    balances[type] = { quota: Number(quota), taken, remaining: Number(quota) - taken };
  }
  res.json({ balances });
}));

export default router;
