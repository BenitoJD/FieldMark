import { useSyncExternalStore } from 'react';
import { getUpdateState, subscribeUpdates, type UpdateState } from '../services/updates/updateStore';

/** Subscribe to the shared update state (single source of truth). */
export function useAppUpdate(): UpdateState {
  return useSyncExternalStore(subscribeUpdates, getUpdateState, getUpdateState);
}
