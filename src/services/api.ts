/**
 * API client — the single HTTP surface to the Grace Wood Industry backend.
 *
 * Replaces the former Supabase client. Owns:
 *   - JWT token storage (access + refresh) in localStorage
 *   - Automatic refresh-once-and-retry on 401
 *   - Typed helpers used by every domain service
 *   - File URL builders (public files, tokenized selfie downloads)
 */

// Build-time constant injected by vite.config.ts (defaults to "" in production
// builds => same-origin; explicit VITE_API_URL only for split-origin deploys).
declare const __API_URL__: string | undefined;
const API_URL: string =
  (typeof __API_URL__ === 'string' && __API_URL__) ||
  window.location.origin;

/** Absolute API origin. The native background worker needs this because it
 *  has no WebView/window to fall back to. */
export function getApiBaseUrl(): string {
  return API_URL;
}

const TOKEN_KEY = 'gw-auth-tokens';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

// --- token storage -----------------------------------------------------------

export function getTokens(): AuthTokens | null {
  try {
    const raw = localStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.accessToken && parsed?.refreshToken) return parsed;
    return null;
  } catch {
    return null;
  }
}

export function setTokens(tokens: AuthTokens): void {
  localStorage.setItem(TOKEN_KEY, JSON.stringify(tokens));
}

export function clearTokens(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export function isApiConfigured(): boolean {
  // The backend URL always resolves (same-origin fallback), so the app is
  // effectively always "configured" — a bad URL surfaces as request errors.
  return Boolean(API_URL);
}

// --- errors ------------------------------------------------------------------

/** Dispatched on window when a request fails with a network error or 5xx. */
export const API_ERROR_EVENT = 'gw-api-error';

/**
 * Dispatched on window when the stored session can no longer be refreshed
 * (refresh token revoked/expired, account deactivated). AuthContext listens
 * and ends the session, so an open tab never keeps rendering an authenticated
 * shell whose every request fails with 401.
 */
export const AUTH_EXPIRED_EVENT = 'gw-auth-expired';

function dispatchAuthExpired(): void {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));
  } catch {
    /* no window (SSR/tests) */
  }
}

function notifyApiError(status: number, path: string, message?: string): void {
  try {
    window.dispatchEvent(new CustomEvent(API_ERROR_EVENT, { detail: { status, path, message } }));
  } catch {
    /* no window (SSR/tests) */
  }
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'ApiError';
  }
}

// --- core fetch --------------------------------------------------------------

let refreshInFlight: Promise<boolean> | null = null;

/** Exchange the refresh token for a fresh pair. Returns success. */
async function refreshTokens(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const tokens = getTokens();
        if (!tokens) return false;
        const res = await fetch(`${API_URL}/api/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: tokens.refreshToken }),
        });
        if (!res.ok) {
          // A definitive auth rejection ends the session (the refresh token
          // will never work again). A transient 4xx/5xx from a proxy, or a
          // network failure below, must keep the stored refresh token so a
          // later retry can still recover the session.
          if (res.status === 401 || res.status === 403) {
            clearTokens();
            dispatchAuthExpired();
          }
          return false;
        }
        const data = await res.json();
        setTokens({ accessToken: data.accessToken, refreshToken: data.refreshToken });
        return true;
      } catch {
        // Network error — transient; keep the stored refresh token for a retry.
        return false;
      } finally {
        // Release the single-flight slot on the next microtask so concurrent
        // 401 handlers all await the same attempt.
        setTimeout(() => { refreshInFlight = null; }, 0);
      }
    })();
  }
  return refreshInFlight;
}

/**
 * Exchange the stored refresh token for a new pair (single-flight).
 * Used by the fetch-based SSE reader, which must build its own request and
 * therefore cannot rely on apiFetch's automatic 401 retry.
 */
export async function refreshAuthToken(): Promise<boolean> {
  return refreshTokens();
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  /** Skip the automatic refresh-and-retry (used by the auth endpoints themselves). */
  noAuthRetry?: boolean;
  /** Raw body instead of JSON (FormData / Blob / string). */
  rawBody?: BodyInit;
  headers?: Record<string, string>;
}

export async function apiFetch<T = any>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    method = 'GET',
    body,
    noAuthRetry,
    rawBody,
    headers = {},
  } = options;

  const doFetch = async (): Promise<Response> => {
    const tokens = getTokens();
    const init: RequestInit = {
      method,
      headers: {
        ...(rawBody ? {} : body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(tokens ? { Authorization: `Bearer ${tokens.accessToken}` } : {}),
        ...headers,
      },
      body: rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined),
    };
    return fetch(`${API_URL}${path}`, init);
  };

  let res: Response;
  try {
    res = await doFetch();
  } catch (err) {
    // Fetch-level failure (offline, DNS, CORS) — let the UI surface it globally.
    notifyApiError(0, path, err instanceof Error ? err.message : String(err));
    throw err;
  }

  // 401 → try one refresh + retry (unless this call opted out).
  if (res.status === 401 && !noAuthRetry) {
    const refreshed = await refreshTokens();
    if (refreshed) {
      res = await doFetch();
    }
  }

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
    } catch { /* non-JSON error body */ }
    if (res.status >= 500) notifyApiError(res.status, path, message);
    throw new ApiError(res.status, message);
  }

  if (res.status === 204) return undefined as T;
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) return res.json();
  return res.text() as unknown as T;
}

export const api = {
  get: <T = any>(path: string) => apiFetch<T>(path),
  post: <T = any>(path: string, body?: unknown) => apiFetch<T>(path, { method: 'POST', body }),
  patch: <T = any>(path: string, body?: unknown) => apiFetch<T>(path, { method: 'PATCH', body }),
  put: <T = any>(path: string, body?: unknown) => apiFetch<T>(path, { method: 'PUT', body }),
  del: <T = any>(path: string) => apiFetch<T>(path, { method: 'DELETE' }),
};

// --- multipart upload ----------------------------------------------------------

export async function uploadFile<T = any>(
  path: string,
  file: Blob | File,
  filename = 'upload.webp',
  fields: Record<string, string> = {},
): Promise<T> {
  const form = new FormData();
  form.append('file', file, filename);
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return apiFetch<T>(path, { method: 'POST', rawBody: form });
}

// --- file URLs ------------------------------------------------------------------

/** Public files (avatars, org logos) are served at /files/<path>. */
export function getFileUrl(relPath: string | null | undefined): string | undefined {
  if (!relPath) return undefined;
  if (/^https?:\/\//.test(relPath)) return relPath; // already absolute (legacy data)
  return `${API_URL}/files/${relPath.replace(/^\/+/, '')}`;
}

/**
 * Attendance photos are private. Ask the backend for short-lived tokenized
 * URLs that <img> tags can use directly (mirrors the old signed-URL behavior).
 * The response keeps the legacy `url` (check-in selfie) and adds the rear /
 * check-out photos.
 */
export interface AttendancePhotoUrls {
  url: string | null;
  contextUrl: string | null;
  checkoutUrl: string | null;
  checkoutContextUrl: string | null;
}

export async function getAttendancePhotoUrls(recordId: string): Promise<AttendancePhotoUrls> {
  const empty: AttendancePhotoUrls = { url: null, contextUrl: null, checkoutUrl: null, checkoutContextUrl: null };
  try {
    const data = await apiFetch<Partial<AttendancePhotoUrls>>(
      `/api/uploads/selfie-url/${recordId}`,
    );
    return {
      url: data?.url ?? null,
      contextUrl: data?.contextUrl ?? null,
      checkoutUrl: data?.checkoutUrl ?? null,
      checkoutContextUrl: data?.checkoutContextUrl ?? null,
    };
  } catch {
    return empty;
  }
}

/** Single-photo helper kept for callers that only need the check-in selfie. */
export async function getSelfieUrl(recordId: string, _expiresIn = 3600): Promise<string | null> {
  const urls = await getAttendancePhotoUrls(recordId);
  return urls.url;
}

// --- shared user mapping ---------------------------------------------------------

/** Map a profiles row (snake_case) to the frontend `User` model. */
export function buildUserFromProfile(profile: any): import('../types').User {
  return {
    id: profile.id,
    // /api/auth returns camelCase (employeeId) while raw profiles rows use
    // snake_case (employee_id). Accept both so the signed-in user always gets
    // their GW-#### code (the audit modal renders this for "ID: ...").
    employeeId: profile.employeeId || profile.employee_id || '',
    name: profile.name || 'User',
    email: profile.email || '',
    role: (profile.role || 'EMPLOYEE').toString().toUpperCase() as any,
    department: profile.department || 'Unassigned',
    designation: profile.designation || 'Staff',
    teamId: profile.team_id || profile.teamId || undefined,
    organizationId: profile.organization_id || profile.organizationId || undefined,
    lineManagerId: profile.line_manager_id || profile.lineManagerId || undefined,
    teamName: profile.team_name || profile.teamName || undefined,
    lineManagerName: profile.line_manager_name || profile.lineManagerName || undefined,
    shiftName: profile.shift_name || profile.shiftName || undefined,
    shiftId: profile.shift_id || profile.shiftId || undefined,
    avatar: getFileUrl(profile.avatar),
  };
}