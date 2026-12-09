import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, uploadFile } from '../services/api';
import { attendanceService } from '../services/attendance.service';
import { checkInSyncQueue } from '../services/attendance/syncQueue';
import { QUEUE_DEFAULTS } from '../services/attendance/syncQueue.types';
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
  mode: 'SEQUENTIAL',
  source: 'webcam',
  skewMs: 1500,
  skewSource: 'sequential',
  frontCapturedAt: 1000,
  rearCapturedAt: 2500,
  environment: 'test',
  capabilities: { native: false, simultaneous: false, sequential: true, videoInputs: 2 },
};

const bigDataUrl = (tag: string) => 'data:image/jpeg;base64,' + tag.repeat(2000);

const record = (over: Partial<Attendance> = {}): Attendance => ({
  id: '',
  employeeId: 'E1',
  employeeName: 'Test Employee',
  date: '2026-12-09',
  status: 'PRESENT',
  checkIn: '09:00',
  selfie: bigDataUrl('A'),
  contextPhoto: bigDataUrl('B'),
  captureMode: 'SEQUENTIAL',
  captureSkewMs: 1500,
  captureMeta: meta,
  ...over,
});

const networkError = () => Object.assign(new Error('offline'), { status: null });

describe('dual-camera offline storage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    checkInSyncQueue.clear();
    (api.post as any).mockResolvedValue({ data: { id: 'rec-1' } });
    (api.patch as any).mockResolvedValue({ data: {} });
    (uploadFile as any).mockResolvedValue({ path: 'ok' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the punch and selfie when only the full two-photo payload exceeds storage', async () => {
    (api.post as any).mockRejectedValue(networkError());
    const original = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      // Full pair is > 4 KB of data URLs; the selfie-only fallback is ~2 KB.
      if (key === QUEUE_DEFAULTS.storageKey && value.length > 3200) {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      return original.call(this, key, value);
    });

    await expect(attendanceService.saveAttendance(record())).rejects.toMatchObject({
      queued: true,
      contextDropped: true,
    });

    const entries = checkInSyncQueue.list();
    expect(entries).toHaveLength(1);
    expect((entries[0].payload as Attendance).selfie).toBe(bigDataUrl('A'));
    expect((entries[0].payload as Attendance).contextPhoto).toBeUndefined();
    spy.mockRestore();
  });

  it('reports a hard failure instead of "saved offline" when nothing can be persisted', async () => {
    (api.post as any).mockRejectedValue(networkError());
    const original = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === QUEUE_DEFAULTS.storageKey) {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      return original.call(this, key, value);
    });

    await expect(attendanceService.saveAttendance(record())).rejects.toMatchObject({
      queued: false,
      offlineStoreFailed: true,
    });
    expect(checkInSyncQueue.list()).toHaveLength(0);
    spy.mockRestore();
  });

  it('clears an older queued photo after a successful upload for the same slot', async () => {
    localStorage.setItem('gw_pending_selfies', JSON.stringify([
      {
        recordId: 'rec-1',
        stage: 'checkin',
        kind: 'selfie',
        photoDataUrl: bigDataUrl('OLD'),
        queuedAt: Date.now() - 60_000,
      },
    ]));

    await attendanceService.saveAttendance(record({ contextPhoto: undefined }));

    await vi.waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(localStorage.getItem('gw_pending_selfies')).toBeNull());
  });

  it('does not retry or queue a deterministic 4xx photo rejection', async () => {
    (uploadFile as any).mockRejectedValue(Object.assign(new Error('record gone'), { status: 404 }));

    await attendanceService.uploadCheckoutProof('rec-2', {
      selfie: bigDataUrl('A'),
      captureMode: 'SEQUENTIAL',
      captureSkewMs: 1500,
      captureMeta: meta,
    });

    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('gw_pending_selfies')).toBeNull();
  });
});
