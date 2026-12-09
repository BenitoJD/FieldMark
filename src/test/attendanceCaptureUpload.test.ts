import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { api, uploadFile } from '../services/api';
import { attendanceService } from '../services/attendance.service';
import type { Attendance } from '../types';
import type { CaptureMetadata } from '../services/dualCamera/types';

vi.mock('../services/api', () => ({
  api: {
    post: vi.fn(),
    get: vi.fn(),
    patch: vi.fn(),
    del: vi.fn(),
  },
  uploadFile: vi.fn(),
  getSelfieUrl: vi.fn(),
  getAttendancePhotoUrls: vi.fn(),
}));
vi.mock('../services/api.client', () => ({
  apiClient: { notify: vi.fn(), subscribe: vi.fn() },
  dedupe: async (_key: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('../utils/imageConvert', () => ({
  convertToWebP: vi.fn(async () => new Blob(['webp'], { type: 'image/webp' })),
}));

const meta: CaptureMetadata = {
  mode: 'CONCURRENT',
  source: 'webcam',
  skewMs: 4,
  skewSource: 'same-frame',
  frontCapturedAt: 1000,
  rearCapturedAt: 1000,
  environment: 'test',
  capabilities: { native: false, simultaneous: true, sequential: true, videoInputs: 2 },
};

const baseRecord = (over: Partial<Attendance> = {}): Attendance => ({
  id: '',
  employeeId: 'E1',
  employeeName: 'Test Employee',
  date: '2026-12-09',
  status: 'PRESENT',
  checkIn: '09:00',
  selfie: 'data:image/jpeg;base64,front',
  contextPhoto: 'data:image/jpeg;base64,rear',
  captureMode: 'CONCURRENT',
  captureSkewMs: 4,
  captureMeta: meta,
  ...over,
});

describe('attendance dual-photo uploads', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    (api.post as Mock).mockResolvedValue({ data: { id: 'rec-1' } });
    (api.patch as Mock).mockResolvedValue({ data: {} });
    (uploadFile as Mock).mockResolvedValue({ path: 'ok' });
  });

  it('uploads both check-in photos to the stage-specific endpoint with metadata', async () => {
    await attendanceService.saveAttendance(baseRecord());

    await vi.waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(2));
    const calls = (uploadFile as Mock).mock.calls;
    const selfieCall = calls.find((call) => String(call[0]).endsWith('/checkin/selfie'));
    const contextCall = calls.find((call) => String(call[0]).endsWith('/checkin/context'));

    expect(selfieCall?.[0]).toBe('/api/uploads/photo/rec-1/checkin/selfie');
    expect(contextCall?.[0]).toBe('/api/uploads/photo/rec-1/checkin/context');
    expect(selfieCall?.[2]).toBe('checkin-selfie.webp');
    expect(contextCall?.[2]).toBe('checkin-context.webp');
    expect(selfieCall?.[3]).toEqual(expect.objectContaining({
      captureMode: 'CONCURRENT',
      skewMs: '4',
      captureMeta: expect.stringContaining('"same-frame"'),
    }));
    expect(JSON.parse(String(selfieCall?.[3]?.captureMeta))).toMatchObject({ mode: 'CONCURRENT', skewMs: 4 });
  });

  it('uploads the check-out pair separately from the check-in pair', async () => {
    await attendanceService.uploadCheckoutProof('rec-2', {
      selfie: 'data:image/jpeg;base64,out-front',
      contextPhoto: 'data:image/jpeg;base64,out-rear',
      captureMode: 'SEQUENTIAL',
      captureSkewMs: 1820,
      captureMeta: { ...meta, mode: 'SEQUENTIAL', skewSource: 'sequential', skewMs: 1820 },
    });

    const calls = (uploadFile as Mock).mock.calls;
    expect(calls.map((call) => call[0])).toEqual(expect.arrayContaining([
      '/api/uploads/photo/rec-2/checkout/selfie',
      '/api/uploads/photo/rec-2/checkout/context',
    ]));
    const selfieCall = calls.find((call) => String(call[0]).endsWith('/checkout/selfie'));
    expect(selfieCall?.[3]).toEqual(expect.objectContaining({ captureMode: 'SEQUENTIAL', skewMs: '1820' }));
  });

  it('retries a queued legacy selfie through the new photo endpoint', async () => {
    localStorage.setItem('gw_pending_selfies', JSON.stringify([
      { recordId: 'rec-legacy', selfieDataUrl: 'data:image/jpeg;base64,queued', queuedAt: Date.now() },
    ]));

    await attendanceService.retryPendingPhotos();

    expect(uploadFile).toHaveBeenCalledWith(
      '/api/uploads/photo/rec-legacy/checkin/selfie',
      expect.any(Blob),
      'checkin-selfie.webp',
      expect.any(Object),
    );
    expect(localStorage.getItem('gw_pending_selfies')).toBeNull();
  });

  it('keeps a failed queued photo for the next retry', async () => {
    (uploadFile as Mock).mockRejectedValue(new Error('offline'));
    localStorage.setItem('gw_pending_selfies', JSON.stringify([
      {
        recordId: 'rec-queued',
        stage: 'checkin',
        kind: 'context',
        photoDataUrl: 'data:image/jpeg;base64,queued',
        queuedAt: Date.now(),
      },
    ]));

    await attendanceService.retryPendingPhotos();

    const raw = JSON.parse(localStorage.getItem('gw_pending_selfies') || '[]');
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ recordId: 'rec-queued', stage: 'checkin', kind: 'context' });
  });
});
