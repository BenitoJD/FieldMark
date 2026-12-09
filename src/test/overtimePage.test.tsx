import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Overtime from '../pages/Overtime';
import { toLocalYMD } from '../utils/attendanceUtils';

const getAttendance = vi.fn();
const getConfig = vi.fn();
const updateOvertimeApproval = vi.fn();

vi.mock('../services/hrService', () => ({
  hrService: {
    getAttendance: (...args: any[]) => getAttendance(...args),
    getConfig: (...args: any[]) => getConfig(...args),
    updateOvertimeApproval: (...args: any[]) => updateOvertimeApproval(...args),
  },
}));

vi.mock('../services/attendance.service', () => ({
  attendanceService: { clearCache: vi.fn() },
}));

vi.mock('../context/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

const admin = { id: 'u1', name: 'Admin', role: 'ADMIN', email: 'a@example.com' } as any;
const employee = { id: 'u2', name: 'Asha Rao', role: 'EMPLOYEE', email: 'asha@example.com' } as any;

const record = (overrides: Record<string, unknown> = {}) => ({
  id: 'a1',
  profileId: 'p1',
  employeeId: 'p1',
  employeeName: 'Asha Rao',
  date: toLocalYMD(new Date()),
  checkIn: '09:00',
  checkOut: '19:00',
  status: 'PRESENT',
  overtimeMinutes: 120,
  overtimeStatus: 'PENDING',
  location: { lat: 0, lng: 0, address: 'Office' },
  ...overrides,
});

beforeEach(() => {
  getAttendance.mockReset();
  getConfig.mockReset();
  updateOvertimeApproval.mockReset();
  getConfig.mockResolvedValue({ overtimeEnabled: true });
  updateOvertimeApproval.mockResolvedValue(undefined);
});

afterEach(() => cleanup());

describe('Overtime page', () => {
  it('renders counted overtime from attendance records', async () => {
    getAttendance.mockResolvedValue([record()]);

    render(<Overtime user={admin} />);

    await waitFor(() => expect(getAttendance).toHaveBeenCalled());
    expect(await screen.findByText('Asha Rao')).toBeInTheDocument();
    expect(screen.getByText('Calculated overtime')).toBeInTheDocument();
    expect(screen.getAllByText('2h').length).toBeGreaterThan(0);
  });

  it('lets an admin approve pending overtime', async () => {
    getAttendance.mockResolvedValue([record({ overtimeStatus: 'PENDING', overtimeMinutes: 120 })]);

    render(<Overtime user={admin} />);

    await screen.findByText('Asha Rao');
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByRole('heading', { name: 'Review overtime' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(updateOvertimeApproval).toHaveBeenCalledWith(
      'a1',
      expect.objectContaining({ status: 'APPROVED', approvedMinutes: 120 }),
    ));
  });

  it('does not show approval actions to employees', async () => {
    getAttendance.mockResolvedValue([record({ overtimeStatus: 'PENDING' })]);

    render(<Overtime user={employee} />);

    await screen.findByText('Asha Rao');
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
    expect(screen.getAllByText('Pending').length).toBeGreaterThan(0);
  });

  it('explains when overtime tracking is disabled', async () => {
    getConfig.mockResolvedValue({ overtimeEnabled: false });
    getAttendance.mockResolvedValue([]);

    render(<Overtime user={admin} />);

    expect(await screen.findByText('Overtime tracking is turned off.')).toBeInTheDocument();
    expect(screen.getByText('No overtime in this period')).toBeInTheDocument();
  });
});
