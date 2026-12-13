/** Per-provider politeness limits, rate limiting and circuit breaking. */

import type { ProviderId } from './types';

export interface ProviderBudget {
  /** Minimum gap between two requests to this provider, ms. */
  minIntervalMs: number;
  /** Per-request timeout, ms. */
  timeoutMs: number;
  /** Consecutive failures that open the circuit. */
  failureThreshold: number;
  /** How long an opened circuit stays open, ms. */
  cooldownMs: number;
}

export const PROVIDER_BUDGETS: Record<ProviderId, ProviderBudget> = {
  // ArcGIS World Geocoding: no published per-second quota for the anonymous
  // service; stay well under it and back off hard on 429.
  arcgis: { minIntervalMs: 220, timeoutMs: 4500, failureThreshold: 4, cooldownMs: 5 * 60_000 },
  // Photon (Komoot) asks for modest traffic and blocks noisy clients.
  photon: { minIntervalMs: 250, timeoutMs: 4500, failureThreshold: 4, cooldownMs: 5 * 60_000 },
  // Nominatim's usage policy is 1 request/second, absolute.
  nominatim: { minIntervalMs: 1100, timeoutMs: 5000, failureThreshold: 3, cooldownMs: 10 * 60_000 },
  bigdatacloud: { minIntervalMs: 200, timeoutMs: 4000, failureThreshold: 5, cooldownMs: 3 * 60_000 },
};

interface ProviderState {
  lastCallAt: number;
  chain: Promise<unknown>;
  consecutiveFailures: number;
  openUntil: number;
  totalCalls: number;
  totalFailures: number;
  lastError: string | null;
}

const state = new Map<ProviderId, ProviderState>();

function stateOf(provider: ProviderId): ProviderState {
  let entry = state.get(provider);
  if (!entry) {
    entry = {
      lastCallAt: 0,
      chain: Promise.resolve(),
      consecutiveFailures: 0,
      openUntil: 0,
      totalCalls: 0,
      totalFailures: 0,
      lastError: null,
    };
    state.set(provider, entry);
  }
  return entry;
}

export function isProviderOpen(provider: ProviderId): boolean {
  const entry = stateOf(provider);
  return entry.openUntil > Date.now();
}

/**
 * Run one request against a provider behind its rate limit and circuit
 * breaker. Requests to the same provider are serialised so the minimum gap is
 * real, while different providers still run in parallel.
 */
export async function withProviderBudget<T>(
  provider: ProviderId,
  run: () => Promise<T>,
): Promise<T | null> {
  const budget = PROVIDER_BUDGETS[provider];
  const entry = stateOf(provider);
  if (entry.openUntil > Date.now()) return null;

  const task = entry.chain.then(async () => {
    const waitMs = budget.minIntervalMs - (Date.now() - entry.lastCallAt);
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    entry.lastCallAt = Date.now();
    entry.totalCalls += 1;
    try {
      const result = await run();
      entry.consecutiveFailures = 0;
      entry.lastError = null;
      return result;
    } catch (error) {
      entry.consecutiveFailures += 1;
      entry.totalFailures += 1;
      entry.lastError = error instanceof Error ? error.message : String(error);
      if (entry.consecutiveFailures >= budget.failureThreshold) {
        entry.openUntil = Date.now() + budget.cooldownMs;
      }
      return null;
    }
  });

  // Keep the chain going even when this request fails, and never let an
  // unhandled rejection escape.
  entry.chain = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

export interface ProviderHealth {
  provider: ProviderId;
  open: boolean;
  openUntil: string | null;
  consecutiveFailures: number;
  totalCalls: number;
  totalFailures: number;
  lastError: string | null;
}

export function providerHealth(): ProviderHealth[] {
  return (Object.keys(PROVIDER_BUDGETS) as ProviderId[]).map((provider) => {
    const entry = stateOf(provider);
    return {
      provider,
      open: entry.openUntil > Date.now(),
      openUntil: entry.openUntil > Date.now() ? new Date(entry.openUntil).toISOString() : null,
      consecutiveFailures: entry.consecutiveFailures,
      totalCalls: entry.totalCalls,
      totalFailures: entry.totalFailures,
      lastError: entry.lastError,
    };
  });
}

/** Test helper: clear all breaker/rate-limit state. */
export function resetProviderState(): void {
  state.clear();
}
