
import { api } from './api';
import { convertToWebP } from '../utils/imageConvert';

const subscribers: Set<() => void> = new Set();

// Request deduplication: prevents duplicate in-flight requests for the same key
const inflightRequests = new Map<string, Promise<any>>();

export function dedupe<T>(key: string, fn: () => Promise<T>): Promise<T> {
  if (inflightRequests.has(key)) return inflightRequests.get(key)! as Promise<T>;
  const promise = fn().finally(() => inflightRequests.delete(key));
  inflightRequests.set(key, promise);
  return promise;
}

// Opt-in retry wrapper for transient failures during high concurrency.
// See Others/CONCURRENCY_FIX_RECORD.md for the rationale, scope, and
// rollback plan. Deliberately does NOT retry auth errors (401/403) —
// that stays the sole responsibility of sessionManager (frozen module).
const RETRY_DELAYS_MS = [250, 750, 2000];

const shouldRetry = (err: any): boolean => {
  // Auto-cancellation — honor the caller's intent, don't retry.
  if (err?.isAbort) return false;
  const status = err?.status ?? err?.response?.status;
  // No status → fetch-level failure (network drop, DNS, CORS preflight). Retry.
  if (status === undefined || status === 0) return true;
  // Transient upstream / rate-limit. Retry.
  if (status === 429 || status === 502 || status === 503 || status === 504) return true;
  // Anything else (400/401/403/404/409/422/500) is either a user-correctable
  // error or a deterministic server bug — retrying won't help and may mask it.
  return false;
};

export async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastErr: any;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      return await fn();
    } catch (e: any) {
      lastErr = e;
      if (attempt === RETRY_DELAYS_MS.length || !shouldRetry(e)) break;
      await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
    }
  }
  throw lastErr;
}

// Deduped async org-id resolver. All services call this on cold cache so only
// one auth.getUser + profiles fetch fires regardless of parallel callers.
let _orgIdPromise: Promise<string | undefined> | null = null;

export async function resolveOrgId(): Promise<string | undefined> {
  const cached = (apiClient as any)._cachedOrgId as string | undefined;
  if (cached) return cached;
  if (!_orgIdPromise) {
    _orgIdPromise = (async () => {
      try {
        const data = await api.get<{ user: any }>('/api/auth/me');
        const orgId = data.user?.organizationId ?? data.user?.organization_id ?? undefined;
        if (orgId) apiClient.setOrganizationId(orgId);
        return orgId;
      } catch {
        return undefined;
      }
    })().finally(() => { _orgIdPromise = null; });
  }
  return _orgIdPromise;
}

export const apiClient = {
  // Cross-cutting helpers; the HTTP surface lives in ./api (single source).
  isApiConfigured: () => true,

  // Event Bus for global state updates
  subscribe(callback: () => void) {
    subscribers.add(callback);
    return () => { subscribers.delete(callback); };
  },

  notify() {
    subscribers.forEach(cb => cb());
  },

  // Helper to get current Organization ID
  // Reads from Supabase session cache (set by authService.login).
  _cachedOrgId: undefined as string | undefined,
  _cachedRole: undefined as string | undefined,

  setOrganizationId(orgId: string | undefined) {
    (this as any)._cachedOrgId = orgId;
  },

  getOrganizationId(): string | undefined {
    return (this as any)._cachedOrgId;
  },

  setAuthRole(role: string | undefined) {
    (this as any)._cachedRole = role;
  },

  getAuthRole(): string | undefined {
    // The in-memory cache can go stale or empty (e.g. after a failed /me call
    // mid-session), which once routed privileged saves to the self-service
    // endpoint. The JWT is the source of truth and lives for the whole
    // session — decode it first and fall back to the cache.
    try {
      const raw = localStorage.getItem('gw-auth-tokens');
      if (raw) {
        const token = JSON.parse(raw)?.accessToken;
        if (typeof token === 'string' && token.split('.').length === 3) {
          const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
          if (payload?.role) return payload.role;
        }
      }
    } catch {
      // malformed token/storage — fall through to the cache
    }
    return (this as any)._cachedRole;
  },

  /** Auth-user id (JWT `sub`) — lets callers guard "self only" actions. */
  getAuthUserId(): string | undefined {
    try {
      const raw = localStorage.getItem('gw-auth-tokens');
      if (raw) {
        const token = JSON.parse(raw)?.accessToken;
        if (typeof token === 'string' && token.split('.').length === 3) {
          const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
          return payload?.sub;
        }
      }
    } catch {
      // ignore
    }
    return undefined;
  },

  // Helpers
  dataURLtoBlob(dataurl: string) {
    const arr = dataurl.split(',');
    const mime = arr[0].match(/:(.*?);/)?.[1];
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) { u8arr[n] = bstr.charCodeAt(n); }
    return new Blob([u8arr], { type: mime });
  },

  async toFormData(data: any, fileName: string = 'file.webp') {
    const formData = new FormData();
    for (const key of Object.keys(data)) {
      const value = data[key];
      if (typeof value === 'string' && value.startsWith('data:image/')) {
        const webpBlob = await convertToWebP(value);
        formData.append(key, webpBlob, fileName);
      } else if (typeof value === 'string' && value.startsWith('data:')) {
        formData.append(key, this.dataURLtoBlob(value), fileName);
      } else if (value !== null && value !== undefined) {
        formData.append(key, value);
      }
    }
    return formData;
  }
};
