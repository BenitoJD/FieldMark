
import { api, uploadFile, getFileUrl, ApiError } from './api';
import { apiClient, dedupe, resolveOrgId } from './api.client';
import { Employee } from '../types';
import { convertToWebP } from '../utils/imageConvert';

let cachedEmployees: Employee[] | null = null;
let empCacheTimestamp = 0;
const EMP_CACHE_TTL = 2 * 60 * 1000;

// Accepts the snake_case REST rows and the camelCase shape /api/employees
// returns (the server maps both ways depending on the endpoint).
function mapProfileToEmployee(r: any): Employee {
  return {
    id: r.id,
    employeeId: r.employee_id ?? r.employeeId ?? '',
    lineManagerId: r.line_manager_id ?? r.lineManagerId ?? undefined,
    teamId: r.team_id ?? r.teamId ?? undefined,
    shiftId: r.shift_id ?? r.shiftId ?? undefined,
    organizationId: r.organization_id ?? r.organizationId,
    name: r.name || 'No Name',
    email: r.email || r.work_email || '',
    role: (r.role || 'EMPLOYEE').toUpperCase(),
    department: r.department || 'Unassigned',
    designation: r.designation || 'Staff',
    avatar: getFileUrl(r.avatar),
    joiningDate: r.joining_date ?? r.joiningDate ?? '',
    mobile: r.mobile || '',
    emergencyContact: r.emergency_contact ?? r.emergencyContact ?? '',
    salary: r.salary || 0,
    status: r.status || 'ACTIVE',
    employmentType: r.employment_type ?? r.employmentType ?? 'PERMANENT',
    location: r.location || '',
    workType: r.work_type ?? r.workType ?? 'OFFICE',
    verified: !!r.verified,
  } as any;
}

const avatarBlobFromDataUrl = async (dataUrl: string): Promise<Blob> => convertToWebP(dataUrl);

export const employeeService = {
  clearCache() {
    cachedEmployees = null;
    empCacheTimestamp = 0;
  },

  async getEmployees(): Promise<Employee[]> {
    // EMPLOYEE accounts cannot list the org directory — the server answers
    // GET /api/employees with 403 "Requires role: ADMIN or HR". Callers that
    // only need their own team derive it from the auth user, so skip the
    // doomed request instead of letting every page log a 403.
    const role = (apiClient.getAuthRole() || '').toUpperCase();
    const canListDirectory = ['ADMIN', 'HR', 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT'].includes(role);
    if (!canListDirectory) return [];

    if (cachedEmployees && Date.now() - empCacheTimestamp < EMP_CACHE_TTL) return cachedEmployees;

    const orgId = await resolveOrgId();
    return dedupe(`employees:${orgId ?? 'none'}`, async () => {
      try {
        // includeInactive keeps offboarded employees visible to the directory,
        // matching the old unfiltered profiles read.
        const res = await api.get<{ employees: any[] }>('/api/employees?includeInactive=1');
        const result = (res?.employees ?? []).map(mapProfileToEmployee);
        cachedEmployees = result;
        empCacheTimestamp = Date.now();
        return result;
      } catch (e: any) {
        // 403 is an expected authorization outcome (role without directory
        // access), not an error worth surfacing to the console/user.
        if (!(e instanceof ApiError && e.status === 403) && e?.status !== 403) {
          console.warn('[EmployeeService] Failed to fetch employees:', e?.message || e);
        }
        return [];
      }
    });
  },

  async addEmployee(emp: Partial<Employee>) {
    const body: any = {
      email: emp.email,
      password: (emp as any).password,
      name: emp.name,
      role: emp.role ? String(emp.role).toUpperCase() : undefined,
      department: emp.department,
      designation: emp.designation,
      employeeId: emp.employeeId,
      lineManagerId: emp.lineManagerId,
      teamId: emp.teamId,
      shiftId: emp.shiftId,
      mobile: emp.mobile,
      joiningDate: emp.joiningDate,
      employmentType: emp.employmentType,
      workType: emp.workType,
      salary: emp.salary,
      location: emp.location,
      emergencyContact: emp.emergencyContact,
    };

    // Avatar: data URL → WebP blob, uploaded once the row exists.
    let avatarBlob: Blob | null = null;
    if (emp.avatar && typeof emp.avatar === 'string' && emp.avatar.startsWith('data:')) {
      avatarBlob = await avatarBlobFromDataUrl(emp.avatar);
    }

    const res = await api.post<{ employee: any }>('/api/employees', body);
    const createdId = res?.employee?.id;

    if (avatarBlob && createdId) {
      try {
        // The upload endpoint stores the file and stamps profiles.avatar.
        await uploadFile(`/api/uploads/avatar?profileId=${createdId}`, avatarBlob, 'avatar.webp');
      } catch (e) {
        console.warn('[EmployeeService] Avatar upload failed:', e);
      }
    }

    employeeService.clearCache();
    apiClient.notify();
  },

  async updateProfile(id: string, updates: Partial<Employee> | any) {
    // /api/employees PATCH takes camelCase field names.
    const payload: any = {};
    if (updates.name !== undefined)        payload.name = updates.name;
    if (updates.email !== undefined)       payload.email = updates.email;
    if (updates.role !== undefined)        payload.role = updates.role.toUpperCase();
    if (updates.department !== undefined)  payload.department = updates.department;
    if (updates.designation !== undefined) payload.designation = updates.designation;
    if (updates.employeeId !== undefined)  payload.employeeId = updates.employeeId;
    if (updates.mobile !== undefined)      payload.mobile = updates.mobile;
    if (updates.joiningDate !== undefined) payload.joiningDate = updates.joiningDate;
    if (updates.employmentType !== undefined) payload.employmentType = updates.employmentType;
    if (updates.workType !== undefined)    payload.workType = updates.workType;
    if (updates.salary !== undefined)      payload.salary = updates.salary;
    if (updates.location !== undefined)    payload.location = updates.location;
    if (updates.emergencyContact !== undefined) payload.emergencyContact = updates.emergencyContact;

    const lmId = updates.lineManagerId ?? updates.line_manager_id;
    if (lmId !== undefined) payload.lineManagerId = lmId === '' ? null : lmId;

    const tId = updates.teamId ?? updates.team_id;
    if (tId !== undefined) payload.teamId = tId === '' ? null : tId;

    const sId = updates.shiftId ?? updates.shift_id;
    if (sId !== undefined) payload.shiftId = sId === '' ? null : sId;

    const role = apiClient.getAuthRole();
    const isPrivileged = role === 'ADMIN' || role === 'HR';

    // Password handling:
    //  - with the current password → self-service change-password (server
    //    verifies the old password, exactly like the old re-auth flow);
    //  - without it, ADMIN/HR may reset through the employees PATCH;
    //  - plain employees without the current password cannot change it.
    if (updates.password) {
      if (updates.oldPassword) {
        await api.post('/api/auth/change-password', {
          currentPassword: updates.oldPassword,
          newPassword: updates.password,
        });
      } else if (isPrivileged) {
        payload.password = updates.password;
      } else {
        throw new Error('Current password is required to change your password.');
      }
    }

    // Avatar upload to the server's file store (it stamps profiles.avatar).
    if (updates.avatar && typeof updates.avatar === 'string' && updates.avatar.startsWith('data:')) {
      try {
        const blob = await avatarBlobFromDataUrl(updates.avatar);
        await uploadFile(`/api/uploads/avatar?profileId=${id}`, blob, 'avatar.webp');
      } catch (e) {
        console.warn('[EmployeeService] Avatar upload failed:', e);
      }
    }

    if (Object.keys(payload).length > 0) {
      if (isPrivileged) {
        // NOTE: never console.log the payload here — it contains name, email
        // and mobile (PII).
        await api.patch(`/api/employees/${id}`, payload);
      } else if (id === apiClient.getAuthUserId()) {
        // Plain employees editing THEMSELVES: the self-service endpoint
        // accepts only personal contact fields.
        const selfPayload: any = {};
        if (payload.name !== undefined)             selfPayload.name = payload.name;
        if (payload.mobile !== undefined)           selfPayload.mobile = payload.mobile;
        if (payload.emergencyContact !== undefined) selfPayload.emergency_contact = payload.emergencyContact;
        if (payload.location !== undefined)         selfPayload.location = payload.location;
        await api.post('/api/auth/update-me', selfPayload);
      } else {
        // Hard guard: never route ANOTHER user's edit through the self-service
        // endpoint — update-me would silently rename the logged-in account and
        // drop every other field (the P0 corruption bug found in testing).
        throw new Error('You do not have permission to edit this profile. Please reload the page and try again.');
      }
    }

    employeeService.clearCache();
    apiClient.notify();
  },

  async deleteEmployee(id: string) {
    await api.del(`/api/employees/${id}`);
    employeeService.clearCache();
    apiClient.notify();
  },

  async offboardEmployee(id: string) {
    await api.post(`/api/employees/${id}/offboard`);
    employeeService.clearCache();
    apiClient.notify();
  },

  async reactivateEmployee(id: string) {
    await api.post(`/api/employees/${id}/reactivate`);
    employeeService.clearCache();
    apiClient.notify();
  },
};
