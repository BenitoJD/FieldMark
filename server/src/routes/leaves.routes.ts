import { Router } from 'express';
import { query, getOrgId } from '../db';
import { requireAuth, requireRole, ADMIN_OR_HR } from '../auth';
import { asyncHandler, badRequest, notFound } from '../util';

const router = Router();
router.use(requireAuth);

const READABLE = `id, organization_id, employee_id, employee_name, line_manager_id, to_char(applied_date, 'YYYY-MM-DD') as applied_date,
                  to_char(start_date, 'YYYY-MM-DD') as start_date, to_char(end_date, 'YYYY-MM-DD') as end_date, total_days, type, reason, status, manager_remarks,
                  approver_remarks, decided_by, decided_by_name, decided_at, created, updated`;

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
    if (['MANAGER', 'TEAM_LEAD', 'MANAGEMENT'].includes(user.role)) {
      where += ` and (l.employee_id = (select employee_id from profiles where id = $${meIdx})
        or l.employee_id in (select employee_id from profiles where line_manager_id = $${meIdx}
                             or team_id = (select team_id from profiles where id = $${meIdx})))`;
    } else {
      where += ` and l.employee_id = (select employee_id from profiles where id = $${meIdx})`;
    }
  }

  for (const [key, col] of [['employeeId', 'employee_id'], ['status', 'status']] as const) {
    if (req.query[key]) {
      params.push(req.query[key]);
      where += ` and l.${col} = $${params.length}`;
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

  // Resolve the subject employee
  let employeeId = user.employeeId ?? '';
  let employeeName = user.name ?? '';
  let lineManagerId: string | null = user.lineManagerId;
  if (b.employee_id && ADMIN_OR_HR.includes(user.role)) {
    employeeId = String(b.employee_id);
    employeeName = String(b.employee_name ?? '');
    lineManagerId = b.line_manager_id ?? null;
  }
  if (!employeeId) throw badRequest('employee_id is required');

  if (!b.start_date || !b.end_date || !b.type) {
    throw badRequest('start_date, end_date and type are required');
  }
  if (String(b.end_date) < String(b.start_date)) {
    throw badRequest('end_date cannot be before start_date');
  }

  // Initial status: per-department workflow decides whether HR or the line
  // manager approves first; fall back to PENDING_HR without a manager.
  let status = 'PENDING_MANAGER';
  if (ADMIN_OR_HR.includes(user.role) && b.status) {
    status = String(b.status);
  } else if (!lineManagerId) {
    status = 'PENDING_HR';
  } else {
    const wf = await query(
      `select value from settings s
       join profiles p on p.id = $2
       where s.organization_id = $1 and s.key = 'workflows' limit 1`,
      [orgId, user.id],
    );
    const workflows = wf.rows[0]?.value ? JSON.parse(wf.rows[0].value) : null;
    if (Array.isArray(workflows)) {
      const match = workflows.find((w: any) => w.department === user.department);
      if (match?.approverRole === 'HR' || match?.approverRole === 'ADMIN') status = 'PENDING_HR';
    }
  }

  const stamps = ['APPROVED', 'REJECTED'].includes(status)
    ? { decided_by: user.id, decided_by_name: user.name ?? '', decided_at: new Date().toISOString() }
    : {};
  const { rows } = await query(
    `insert into leaves
       (organization_id, employee_id, employee_name, line_manager_id, applied_date,
        start_date, end_date, total_days, type, reason, status, decided_by, decided_by_name, decided_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     returning ${READABLE}`,
    [
      orgId, employeeId, employeeName, lineManagerId ?? null,
      b.applied_date ?? new Date().toISOString().slice(0, 10),
      b.start_date, b.end_date, b.total_days ?? 1, b.type,
      b.reason ?? null, status, stamps.decided_by ?? null, stamps.decided_by_name ?? null, stamps.decided_at ?? null,
    ],
  );
  res.status(201).json({ data: rows[0] });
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

  // Plain field edit (ADMIN/HR corrections only)
  if (b.employee_id !== undefined || b.start_date !== undefined || b.end_date !== undefined || b.type !== undefined) {
    if (!ADMIN_OR_HR.includes(user.role)) throw badRequest('Only ADMIN/HR can edit leave details');
    const values: Record<string, unknown> = {};
    for (const col of ['employee_id', 'employee_name', 'start_date', 'end_date', 'total_days', 'type', 'reason', 'status', 'manager_remarks', 'approver_remarks']) {
      if (b[col] !== undefined) values[col] = b[col];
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
  const isOwnRequest = leave.employee_id === user.employeeId;

  // Self-cancel of a not-yet-decided request is always allowed; every other
  // decision on one's own request is forbidden (upstream migration 0053).
  const isSelfCancel = nextStatus === 'CANCELLED' && isOwnRequest && !isHrAdmin;
  if (isOwnRequest && !isSelfCancel) {
    throw badRequest('You cannot decide on your own leave request');
  }

  const allowed =
    isSelfCancel ||
    (nextStatus === 'PENDING_HR' && isManagerial && leave.status === 'PENDING_MANAGER') ||
    (['APPROVED', 'REJECTED'].includes(nextStatus) && isHrAdmin &&
      ['PENDING_HR', 'PENDING_MANAGER'].includes(leave.status)) ||
    (isHrAdmin && ['PENDING_MANAGER', 'PENDING_HR'].includes(nextStatus));

  if (!allowed) throw badRequest(`Cannot move request from ${leave.status} to ${nextStatus}`);

  const stamps: Record<string, unknown> = { status: nextStatus };
  if (['APPROVED', 'REJECTED'].includes(nextStatus)) {
    stamps.decided_by = user.id;
    stamps.decided_by_name = user.name;
    stamps.decided_at = new Date().toISOString();
    if (nextStatus === 'APPROVED') stamps.approver_remarks = b.approver_remarks ?? null;
    else stamps.manager_remarks = b.manager_remarks ?? b.remarks ?? null;
  } else {
    stamps.manager_remarks = b.manager_remarks ?? null;
  }

  const keys = Object.keys(stamps);
  const setSql = keys.map((k, i) => `${k} = $${i + 3}`).join(', ');
  const { rows } = await query(
    `update leaves set ${setSql} where id = $1 and organization_id = $2 returning ${READABLE}`,
    [req.params.id, orgId, ...keys.map(k => stamps[k])],
  );
  res.json({ data: rows[0] });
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
  const policy = policyRow.rows[0]?.value ? JSON.parse(policyRow.rows[0].value) : { ANNUAL: 15, CASUAL: 10, SICK: 14 };

  const { rows } = await query(
    `select type, coalesce(sum(total_days), 0) as taken
     from leaves
     where organization_id = $1 and employee_id = $2 and status = 'APPROVED'
     group by type`,
    [orgId, user.employeeId ?? ''],
  );

  const balances: Record<string, { quota: number; taken: number; remaining: number }> = {};
  for (const [type, quota] of Object.entries(policy)) {
    const taken = parseFloat(String(rows.find(r => r.type === type)?.taken ?? '0'));
    balances[type] = { quota: Number(quota), taken, remaining: Number(quota) - taken };
  }
  res.json({ balances });
}));

export default router;
