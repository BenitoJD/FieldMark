
import { todayYMD } from '../utils/date';
import { api } from './api';
import { apiClient, dedupe } from './api.client';
import { LeaveRequest, LeaveBalance } from '../types';
import { organizationService } from './organization.service';
import { employeeService } from './employee.service';

let cachedLeaves: LeaveRequest[] | null = null;
let leaveCacheTimestamp = 0;
const LEAVE_CACHE_TTL = 2 * 60 * 1000;

const mapLeave = (r: any): LeaveRequest => ({
  id: r.id,
  employeeId: r.employee_id ? r.employee_id.toString().trim() : '',
  employeeName: r.employee_name || '',
  lineManagerId: r.line_manager_id ? r.line_manager_id.toString().trim() : undefined,
  appliedDate: r.applied_date,
  startDate: r.start_date,
  endDate: r.end_date,
  totalDays: r.total_days || 0,
  type: r.type,
  reason: r.reason || '',
  status: (r.status || 'PENDING_MANAGER').toString().trim().toUpperCase() as any,
  managerRemarks: r.manager_remarks || '',
  approverRemarks: r.approver_remarks || '',
  decidedBy: r.decided_by || undefined,
  decidedByName: r.decided_by_name || undefined,
  decidedAt: r.decided_at || undefined,
  organizationId: r.organization_id,
});

export const leaveService = {
  clearCache() {
    cachedLeaves = null;
    leaveCacheTimestamp = 0;
  },

  async getLeaves(): Promise<LeaveRequest[]> {
    if (cachedLeaves && Date.now() - leaveCacheTimestamp < LEAVE_CACHE_TTL) return cachedLeaves;
    const orgId = apiClient.getOrganizationId();
    return dedupe(`leaves:${orgId ?? 'none'}`, async () => {
      try {
        // The server scopes rows by role (ADMIN/HR org-wide, managers to their
        // directs, employees to their own), so no client-side org filter.
        const { data } = await api.get<{ data: any[] }>('/api/leaves');

        console.log(`[LeaveService] Fetched ${data?.length ?? 0} leave records`);
        const result = (data ?? []).map(mapLeave);
        cachedLeaves = result;
        leaveCacheTimestamp = Date.now();
        return result;
      } catch (e: any) {
        console.error('[LeaveService] Failed to fetch leaves:', e?.message || e);
        return [];
      }
    });
  },

  async saveLeaveRequest(data: Partial<LeaveRequest>) {
    // The initial status (PENDING_MANAGER vs PENDING_HR) is derived server-side
    // from the department workflow and the employee's line manager, so the
    // client only supplies the leave fields.
    const payload: any = {
      employee_id: data.employeeId?.trim(),
      employee_name: data.employeeName,
      line_manager_id: data.lineManagerId ?? null,
      type: data.type,
      start_date: data.startDate || null,
      end_date: data.endDate || null,
      total_days: Number(data.totalDays) || 0,
      reason: data.reason || '',
      applied_date: todayYMD(),
    };

    await api.post('/api/leaves', payload);
    leaveService.clearCache();
    apiClient.notify();
  },

  async updateLeaveStatus(id: string, status: string, remarks: string, role: string) {
    const update: any = { status };
    if (role === 'MANAGER') {
      update.manager_remarks = remarks;
      if (status === 'APPROVED') update.status = 'PENDING_HR';
    } else if (role === 'ADMIN' || role === 'HR') {
      update.approver_remarks = remarks;
      // The server records the rejection text in manager_remarks; keep both so
      // either view shows what the approver wrote.
      if (status === 'REJECTED') update.manager_remarks = remarks;
    } else {
      update.approver_remarks = remarks;
    }
    try {
      await api.patch(`/api/leaves/${id.trim()}`, update);
    } catch (e: any) {
      if (e?.status === 403) throw new Error('Access Denied');
      throw e;
    }
    leaveService.clearCache();
    apiClient.notify();
  },

  async adminCreateLeave(data: {
    employeeId: string;
    employeeName: string;
    type: string;
    startDate: string;
    endDate: string;
    totalDays: number;
    reason: string;
    status: string;
    remarks: string;
  }) {
    // Resolve the employee's line manager for workflow routing (non-fatal).
    let lineManagerId: string | null = null;
    try {
      const employees = await employeeService.getEmployees();
      lineManagerId = employees.find(e => e.id === data.employeeId.trim())?.lineManagerId ?? null;
    } catch (e) { /* non-fatal */ }

    const payload: any = {
      employee_id: data.employeeId.trim(),
      employee_name: data.employeeName,
      line_manager_id: lineManagerId,
      type: data.type,
      start_date: data.startDate || null,
      end_date: data.endDate || null,
      total_days: Number(data.totalDays) || 0,
      reason: data.reason || '',
      status: data.status || 'APPROVED',
      approver_remarks: data.remarks || '',
      applied_date: todayYMD(),
    };

    await api.post('/api/leaves', payload);
    leaveService.clearCache();
    apiClient.notify();
  },

  async adminUpdateLeave(id: string, data: {
    type?: string;
    startDate?: string;
    endDate?: string;
    totalDays?: number;
    reason?: string;
    status?: string;
    managerRemarks?: string;
    approverRemarks?: string;
  }) {
    const update: any = {};
    if (data.type !== undefined)           update.type = data.type;
    if (data.startDate !== undefined)      update.start_date = data.startDate || null;
    if (data.endDate !== undefined)        update.end_date = data.endDate || null;
    if (data.totalDays !== undefined)      update.total_days = Number(data.totalDays);
    if (data.reason !== undefined)         update.reason = data.reason;
    if (data.managerRemarks !== undefined) update.manager_remarks = data.managerRemarks;
    if (data.approverRemarks !== undefined) update.approver_remarks = data.approverRemarks;

    if (Object.keys(update).length > 0) {
      await api.patch(`/api/leaves/${id.trim()}`, update);
    }

    // A status change must go through the DECISION path, not the plain field
    // edit: the field edit never stamps decided_by/decided_at and never notifies
    // the employee, so an admin approval looked "Not recorded" and was silent.
    if (data.status !== undefined) {
      const remarks = data.approverRemarks ?? data.managerRemarks ?? '';
      await api.patch(`/api/leaves/${id.trim()}`, {
        status: data.status,
        approver_remarks: remarks,
      });
    }

    leaveService.clearCache();
    apiClient.notify();
  },

  async adminDeleteLeave(id: string) {
    try {
      await api.del(`/api/leaves/${id.trim()}`);
    } catch (e: any) {
      if (e?.status === 404) {
        throw new Error('This record could not be deleted. It may belong to another organization.');
      }
      throw new Error('Failed to delete leave record');
    }
    leaveService.clearCache();
    apiClient.notify();
  },

  async getLeaveBalance(employeeId: string): Promise<LeaveBalance> {
    const policy = await organizationService.getLeavePolicy();
    const defaults = policy?.defaults ?? { ANNUAL: 15, CASUAL: 10, SICK: 14 };
    const overrides = policy?.overrides ?? {};
    const quota = overrides[employeeId] || defaults;
    const balance: LeaveBalance = { employeeId };
    for (const [type, amount] of Object.entries(quota)) {
      balance[type] = amount as number;
    }
    try {
      // Approved leaves for this employee (server scopes org + role).
      const { data } = await api.get<{ data: any[] }>(
        `/api/leaves?employeeId=${encodeURIComponent(employeeId.trim())}&status=APPROVED`,
      );
      (data ?? []).forEach(r => {
        const type = (r.type || '') as string;
        if (type in balance && typeof balance[type] === 'number') {
          (balance as any)[type] = (balance[type] as number) - (r.total_days || 0);
        }
      });
      return balance;
    } catch (e) { return balance; }
  },
};
