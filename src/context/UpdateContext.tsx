import React, { createContext, useCallback, useContext, useEffect, useMemo } from 'react';
import { useServiceWorker } from '../hooks/useServiceWorker';
import { useAppUpdate } from '../hooks/useAppUpdate';
import {
  checkForUpdates,
  downloadNativeUpdate,
  installNativeUpdate,
  openNativeInstallSettings,
  refreshInstallPermission,
  startUpdateMonitor,
  type NativeUpdateState,
  type UpdateState,
} from '../services/updates/updateStore';

interface WebUpdateChannel {
  needRefresh: boolean;
  offlineReady: boolean;
  isUpdating: boolean;
  applyUpdate: () => void;
  dismiss: () => void;
}

export interface UpdateContextValue {
  web: WebUpdateChannel;
  native: NativeUpdateState;
  state: UpdateState;
  checkNow: () => Promise<void>;
  downloadNative: () => Promise<void>;
  installNative: () => Promise<void>;
  openInstallSettings: () => Promise<void>;
  refreshPermission: () => Promise<void>;
}

const UpdateContext = createContext<UpdateContextValue | null>(null);

/**
 * Owns the single service-worker registration and the update monitor.
 *
 * There must be exactly one useRegisterSW() in the app: registering twice
 * would install competing handlers and could reload the page twice. The
 * provider is therefore mounted once at the root; all UI reads the context.
 */
export const UpdateProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const sw = useServiceWorker();
  const state = useAppUpdate();

  useEffect(() => startUpdateMonitor(), []);

  const { applyUpdate, close } = sw;
  const checkNow = useCallback(async () => {
    await checkForUpdates({ force: true, autoDownload: true });
  }, []);

  const downloadNative = useCallback(async () => {
    await downloadNativeUpdate();
  }, []);

  const installNative = useCallback(async () => {
    await installNativeUpdate();
  }, []);

  const openInstallSettings = useCallback(async () => {
    await openNativeInstallSettings();
  }, []);

  const refreshPermission = useCallback(async () => {
    await refreshInstallPermission();
  }, []);

  const value = useMemo<UpdateContextValue>(
    () => ({
      web: {
        needRefresh: sw.needRefresh,
        offlineReady: sw.offlineReady,
        isUpdating: sw.isUpdating,
        applyUpdate,
        dismiss: close,
      },
      native: state.native,
      state,
      checkNow,
      downloadNative,
      installNative,
      openInstallSettings,
      refreshPermission,
    }),
    [
      sw.needRefresh,
      sw.offlineReady,
      sw.isUpdating,
      applyUpdate,
      close,
      state,
      checkNow,
      downloadNative,
      installNative,
      openInstallSettings,
      refreshPermission,
    ],
  );

  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
};

export function useAppUpdateContext(): UpdateContextValue {
  const context = useContext(UpdateContext);
  if (!context) {
    throw new Error('useAppUpdateContext must be used inside <UpdateProvider>.');
  }
  return context;
}
