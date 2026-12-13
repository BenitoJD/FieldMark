import React, { createContext, useCallback, useContext, useEffect, useMemo } from 'react';
import { Capacitor } from '@capacitor/core';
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
 * The native shell has no web update channel: its bundle ships inside the APK
 * and is replaced by the native updater. Registering the PWA service worker
 * there would cache the old bundle across APK installs (the "it installed but
 * did not update" bug), so native uses this inert channel instead.
 */
const INERT_WEB_CHANNEL: WebUpdateChannel = {
  needRefresh: false,
  offlineReady: false,
  isUpdating: false,
  applyUpdate: () => {},
  dismiss: () => {},
};

/** Shared provider body: update state, monitor and actions for both shells. */
function useUpdateContextValue(web: WebUpdateChannel): UpdateContextValue {
  const state = useAppUpdate();

  useEffect(() => startUpdateMonitor(), []);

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

  return useMemo<UpdateContextValue>(
    () => ({
      web,
      native: state.native,
      state,
      checkNow,
      downloadNative,
      installNative,
      openInstallSettings,
      refreshPermission,
    }),
    [web, state, checkNow, downloadNative, installNative, openInstallSettings, refreshPermission],
  );
}

/** Browser/PWA: the service worker is the update channel. */
const WebUpdateProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const sw = useServiceWorker();
  const { applyUpdate, close } = sw;

  const web = useMemo<WebUpdateChannel>(
    () => ({
      needRefresh: sw.needRefresh,
      offlineReady: sw.offlineReady,
      isUpdating: sw.isUpdating,
      applyUpdate,
      dismiss: close,
    }),
    [sw.needRefresh, sw.offlineReady, sw.isUpdating, applyUpdate, close],
  );

  const value = useUpdateContextValue(web);
  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
};

/**
 * Android APK: the bundle is part of the APK, and the native updater replaces
 * the whole package. No service worker is registered here — see nativeShell.ts
 * for the one-time purge of registrations left by older builds.
 */
const NativeUpdateProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const value = useUpdateContextValue(INERT_WEB_CHANNEL);
  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
};

/**
 * Owns the update monitor and the update channel for the current shell.
 *
 * There must be exactly one useRegisterSW() in the web app: registering twice
 * would install competing handlers and could reload the page twice. The
 * provider is mounted once at the root; all UI reads the context.
 */
export const UpdateProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  if (Capacitor.isNativePlatform()) {
    return <NativeUpdateProvider>{children}</NativeUpdateProvider>;
  }
  return <WebUpdateProvider>{children}</WebUpdateProvider>;
};

export function useAppUpdateContext(): UpdateContextValue {
  const context = useContext(UpdateContext);
  if (!context) {
    throw new Error('useAppUpdateContext must be used inside <UpdateProvider>.');
  }
  return context;
}
