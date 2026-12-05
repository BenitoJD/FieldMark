/**
 * Local avatar fallbacks.
 *
 * Replaces third-party avatar services (ui-avatars.com): no personal data
 * leaves the device and avatars keep working offline / inside the PWA.
 */

const PALETTE = ['#0f766e', '#2563eb', '#7c3aed', '#db2777', '#b45309', '#15803d', '#be123c', '#4f46e5'];

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = (hash << 5) - hash + value.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

function initials(name: string): string {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Inline SVG data-URI avatar with the user's initials (offline-safe). */
export function avatarDataUri(name?: string | null): string {
  const label = initials(name || 'User');
  const color = PALETTE[hashString(String(name || 'User')) % PALETTE.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">` +
    `<rect width="96" height="96" rx="48" fill="${color}"/>` +
    `<text x="48" y="48" fill="#ffffff" font-family="Arial, Helvetica, sans-serif" font-size="36" font-weight="700" text-anchor="middle" dominant-baseline="central">${label}</text>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** Prefer the stored avatar, fall back to a local initials avatar. */
export function avatarSrc(avatar?: string | null, name?: string | null): string {
  return avatar || avatarDataUri(name);
}
