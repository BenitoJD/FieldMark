/**
 * Unit tests for the DB-backed notification domain that can run without a
 * database (retention pruning uses an injected executor).
 */
import { describe, expect, it, vi } from 'vitest';
import { pruneNotifications } from './notifications';

describe('pruneNotifications', () => {
  it('is disabled when the retention window is 0', async () => {
    const execute = vi.fn();
    expect(await pruneNotifications(execute as never, 0)).toEqual({ deleted: 0, disabled: true });
    expect(execute).not.toHaveBeenCalled();
  });

  it('batches deletes until the table is drained', async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce({ rowCount: 50_000 })
      .mockResolvedValueOnce({ rowCount: 50_000 })
      .mockResolvedValueOnce({ rowCount: 42 });
    const result = await pruneNotifications(execute as never, 365);
    expect(result).toEqual({ deleted: 100_042, disabled: false });
    expect(execute).toHaveBeenCalledTimes(3);
    expect(execute.mock.calls[0][1]).toEqual([365]);
  });

  it('stops after the final short batch', async () => {
    const execute = vi.fn().mockResolvedValue({ rowCount: 10 });
    const result = await pruneNotifications(execute as never, 30);
    expect(result.deleted).toBe(10);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
