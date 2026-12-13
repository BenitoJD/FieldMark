import { describe, expect, it, vi } from 'vitest';
import {
  NATIVE_SW_PURGED_KEY,
  purgeNativeServiceWorker,
  type PurgeDeps,
} from '../services/updates/nativeShell';

function deps(overrides: Partial<PurgeDeps> = {}): PurgeDeps {
  const unregister = vi.fn(async () => true);
  const deleteCache = vi.fn(async () => true);
  const keys = vi.fn(async () => [
    'workbox-precache-v2-https://localhost/',
    'api-rest-v1',
  ]);
  const getRegistrations = vi.fn(async () => [{ unregister }]);
  return {
    isNative: true,
    serviceWorker: {
      controller: {},
      getRegistrations,
    },
    cacheStorage: {
      keys,
      delete: deleteCache,
    },
    storage: {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
    },
    reload: vi.fn(),
    ...overrides,
  };
}

describe('native service-worker purge', () => {
  it('does nothing in a browser', async () => {
    const reload = vi.fn();
    const getRegistrations = vi.fn(async () => []);
    const result = await purgeNativeServiceWorker(
      deps({ isNative: false, reload, serviceWorker: { controller: null, getRegistrations } }),
    );
    expect(result).toBe('ok');
    expect(reload).not.toHaveBeenCalled();
    expect(getRegistrations).not.toHaveBeenCalled();
  });

  it('unregisters the worker, clears caches and reloads once when controlled', async () => {
    const base = deps();
    const unregister = (await base.serviceWorker!.getRegistrations!())[0].unregister;
    const result = await purgeNativeServiceWorker(base);

    expect(result).toBe('reloading');
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(base.cacheStorage!.keys).toHaveBeenCalledTimes(1);
    expect(base.cacheStorage!.delete).toHaveBeenCalledWith(
      'workbox-precache-v2-https://localhost/',
    );
    expect(base.cacheStorage!.delete).toHaveBeenCalledWith('api-rest-v1');
    expect(base.storage!.setItem).toHaveBeenCalledWith(NATIVE_SW_PURGED_KEY, '1');
    expect(base.reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload again in the same session (no loop)', async () => {
    const reload = vi.fn();
    const result = await purgeNativeServiceWorker(
      deps({
        reload,
        storage: {
          getItem: () => '1',
          setItem: vi.fn(),
        },
      }),
    );
    expect(result).toBe('ok');
    expect(reload).not.toHaveBeenCalled();
  });

  it('cleans a registration even when the page is not controlled', async () => {
    const reload = vi.fn();
    const unregister = vi.fn(async () => true);
    const result = await purgeNativeServiceWorker(
      deps({
        serviceWorker: {
          controller: null,
          getRegistrations: vi.fn(async () => [{ unregister }]),
        },
        reload,
      }),
    );
    expect(result).toBe('ok');
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it('is a no-op when there is no worker at all', async () => {
    const keys = vi.fn(async () => []);
    const result = await purgeNativeServiceWorker(
      deps({
        serviceWorker: { controller: null, getRegistrations: vi.fn(async () => []) },
        cacheStorage: { keys, delete: vi.fn(async () => true) },
      }),
    );
    expect(result).toBe('ok');
    expect(keys).not.toHaveBeenCalled();
  });

  it('never blocks boot when storage access throws', async () => {
    const result = await purgeNativeServiceWorker(
      deps({
        serviceWorker: {
          controller: {},
          getRegistrations: vi.fn(async () => {
            throw new Error('boom');
          }),
        },
      }),
    );
    expect(result).toBe('ok');
  });
});
