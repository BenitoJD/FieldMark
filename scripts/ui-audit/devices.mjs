/**
 * Device matrix for visual QA. Widths cover the real breakpoints the app
 * claims to support: small phones, modern phones, tablets (both orientations),
 * laptops, desktops and TV-sized displays.
 */
export const VIEWPORTS = {
  'phone-sm':  { width: 320,  height: 640,  isMobile: true,  hasTouch: true,  label: 'Phone 320 (small Android)' },
  'phone':     { width: 390,  height: 844,  isMobile: true,  hasTouch: true,  label: 'Phone 390 (iPhone 14)' },
  'phone-lg':  { width: 430,  height: 932,  isMobile: true,  hasTouch: true,  label: 'Phone 430 (iPhone Pro Max)' },
  'phone-sm-land': { width: 640, height: 320, isMobile: true, hasTouch: true, label: 'Small phone landscape 640x320' },
  'phone-land': { width: 844, height: 390, isMobile: true,  hasTouch: true,  label: 'Phone landscape 844x390' },
  'tablet':    { width: 768,  height: 1024, isMobile: true,  hasTouch: true,  label: 'Tablet 768 (iPad portrait)' },
  'tablet-lg': { width: 1024, height: 768,  isMobile: true,  hasTouch: true,  label: 'Tablet 1024 (iPad landscape)' },
  'laptop':    { width: 1280, height: 800,  isMobile: false, hasTouch: false, label: 'Laptop 1280x800' },
  'desktop':   { width: 1440, height: 900,  isMobile: false, hasTouch: false, label: 'Desktop 1440x900' },
  'wide':      { width: 1920, height: 1080, isMobile: false, hasTouch: false, label: 'Desktop 1920x1080' },
  'tv':        { width: 2560, height: 1440, isMobile: false, hasTouch: false, label: 'TV/QHD 2560x1440' },
  'tv-4k':     { width: 3840, height: 2160, isMobile: false, hasTouch: false, label: 'TV/4K 3840x2160' },
};

/** Default sweep: every distinct layout family, one representative per class. */
export const DEFAULT_VIEWS = ['phone-sm', 'phone', 'tablet', 'tablet-lg', 'laptop', 'wide', 'tv', 'tv-4k'];

/** Minimal sweep used for fast iteration during fixes. */
export const FAST_VIEWS = ['phone-sm', 'phone', 'tablet', 'laptop', 'wide'];

export const ROUTES = [
  { id: 'dashboard',            hash: '#/dashboard',            name: 'Dashboard' },
  { id: 'profile',              hash: '#/profile',              name: 'My Profile' },
  { id: 'employees',            hash: '#/employees',            name: 'Team Directory' },
  { id: 'attendance-logs',      hash: '#/attendance',           name: 'My Attendance' },
  { id: 'attendance-audit',     hash: '#/attendance-audit',     name: 'Attendance Audit' },
  { id: 'overtime',             hash: '#/overtime',             name: 'Overtime' },
  { id: 'leave',                hash: '#/leaves',               name: 'Leave' },
  { id: 'announcements',        hash: '#/announcements',        name: 'Announcements' },
  { id: 'notifications',        hash: '#/notifications',        name: 'Notifications' },
  { id: 'admin-notifications',  hash: '#/admin-notifications',  name: 'Manage Notifications' },
  { id: 'audit',                hash: '#/audit',                name: 'Audit Trail' },
  { id: 'performance-review',   hash: '#/reviews',              name: 'Performance' },
  { id: 'settings',             hash: '#/settings',             name: 'Settings' },
  { id: 'reports',              hash: '#/reports',              name: 'Reports' },
  { id: 'organization',         hash: '#/organization',         name: 'Organization' },
  { id: 'system-health',        hash: '#/system-health',        name: 'System Health' },
  { id: 'camera-lab',           hash: '#/camera-lab',           name: 'Dual Camera Lab' },
];
