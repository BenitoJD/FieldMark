import { useCallback } from 'react';
import { SubscriptionInfo } from '../types';

interface SubscriptionContextType {
  subscription: SubscriptionInfo | null;
  isLoading: boolean;
  refreshSubscription: () => Promise<void>;
  canPerformAction: (action: 'write' | 'read') => boolean;
}

/**
 * Grace Wood Industry runs as a single, always-active company — there are no
 * trials, subscriptions or ad-supported tiers. The hook keeps its original
 * signature so pages that gate on subscription state keep working unchanged.
 */
const ACTIVE_SUBSCRIPTION: SubscriptionInfo = {
  status: 'ACTIVE',
  isSuperAdmin: false,
  isReadOnly: false,
  isBlocked: false,
  showAds: false,
  isDemo: false,
};

export const useSubscription = (): SubscriptionContextType => {
  const refreshSubscription = useCallback(async () => {
    // Nothing to refresh — the org is always active.
  }, []);

  const canPerformAction = useCallback((_action: 'write' | 'read'): boolean => true, []);

  return {
    subscription: ACTIVE_SUBSCRIPTION,
    isLoading: false,
    refreshSubscription,
    canPerformAction,
  };
};
