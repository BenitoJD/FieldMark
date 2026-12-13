
import type { CaptureMetadata, CaptureMode } from './services/dualCamera/types';

export type Role = 'ADMIN' | 'MANAGER' | 'HR' | 'EMPLOYEE' | 'TEAM_LEAD' | 'MANAGEMENT';
export type WorkType = 'OFFICE' | 'FIELD';
export type SubscriptionStatus = 'ACTIVE';

export interface SocialLink {
  id: string;
  platform: string;
  url: string;
  displayOrder: number;
  isActive: boolean;
  created?: string;
}

export interface ShowcaseOrganization {
  id: string;
  name: string;
  logo: string;
  country?: string;
  industry?: string;
  websiteUrl?: string;
  tagline?: string;
  displayOrder: number;
  isActive: boolean;
  created?: string;
}

export interface AppTheme {
  id: string;
  name: string;
  colors: {
    primary: string;
    hover: string;
    light: string;
  };
}

export interface Organization {
  id: string;
  name: string;
  address?: string;
  logo?: string;
  country?: string;
  created?: string;
  updated?: string;
}

export interface SubscriptionInfo {
  status: SubscriptionStatus;
  isSuperAdmin: boolean;
  isReadOnly: boolean;
  isBlocked: boolean;
  showAds: boolean;
  isDemo: boolean;
}

export interface PlatformStats {
  totalOrganizations: number;
  totalUsers: number;
  activeOrganizations: number;
  trialOrganizations: number;
  expiredOrganizations: number;
  recentRegistrations: number;
}

export interface Team {
  id: string;
  name: string;
  leaderId: string;
  department?: string;
  organizationId?: string;
}

export interface User {
  id: string;
  employeeId: string;
  name: string;
  email: string;
  role: Role;
  department: string;
  designation: string;
  avatar?: string;
  username?: string;
  teamId?: string;
  shiftId?: string;
  organizationId?: string;
  verified?: boolean;
  lineManagerId?: string;
  teamName?: string;
  lineManagerName?: string;
  shiftName?: string;
}

export interface Employee extends User {
  joiningDate: string;
  mobile: string;
  emergencyContact: string;
  salary: number;
  status: 'ACTIVE' | 'INACTIVE' | 'ON_LEAVE';
  employmentType: 'PERMANENT' | 'CONTRACT' | 'TEMPORARY';
  location: string;
  nid?: string;
  password?: string;
  lineManagerId?: string;
  workType: WorkType;
}

export type OvertimeStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface Attendance {
  id: string;
  profileId?: string;
  employeeId: string;
  employeeName?: string;
  date: string;
  checkIn?: string;
  checkOut?: string;
  status: 'PRESENT' | 'ABSENT' | 'LATE' | 'LEAVE' | 'EARLY_OUT' | 'HALF_DAY';
  location?: { lat: number; lng: number; address?: string };
  remarks?: string;
  selfie?: string;
  /** Rear/environment photo from the same punch (dual-camera proof). */
  contextPhoto?: string;
  captureMode?: CaptureMode;
  captureSkewMs?: number;
  captureMeta?: CaptureMetadata;
  /** Counted overtime for this session (minutes), derived by the API from the shift + policy. */
  overtimeMinutes?: number;
  /** Number of DB rows behind a consolidated day (2+ = split shift). */
  sessionCount?: number;
  /** Approval state of the counted overtime (ADMIN/HR decision). */
  overtimeStatus?: OvertimeStatus;
  /** Frozen payable minutes once approved (may be lower than the calculated amount). */
  overtimeApprovedMinutes?: number;
  overtimeDecidedByName?: string;
  overtimeDecidedAt?: string;
  overtimeNote?: string;
  checkoutSelfie?: string;
  checkoutContextPhoto?: string;
  checkoutCaptureMode?: CaptureMode;
  checkoutCaptureSkewMs?: number;
  checkoutCaptureMeta?: CaptureMetadata;
  dutyType?: 'OFFICE' | 'FACTORY';
  organizationId?: string;
}

export interface LeaveRequest {
  id: string;
  employeeId: string;
  employeeName: string;
  lineManagerId?: string;
  type: string;
  startDate: string;
  endDate: string;
  totalDays: number;
  reason: string;
  // The DB check constraint and the API also allow CANCELLED (an employee can
  // withdraw a pending request); omitting it produced blank status badges.
  status: 'PENDING_MANAGER' | 'PENDING_HR' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  appliedDate: string;
  approverRemarks?: string;
  managerRemarks?: string;
  decidedBy?: string;
  decidedByName?: string;
  decidedAt?: string;
  organizationId?: string;
}

export interface LeaveBalance {
  employeeId: string;
  [key: string]: string | number;
}

export interface LeavePolicy {
  defaults: Record<string, number>;
  overrides: Record<string, Record<string, number>>;
}

export interface LeaveWorkflow {
  department: string;
  approverRole: 'LINE_MANAGER' | 'HR' | 'ADMIN';
}

export interface Holiday {
  id: string;
  date: string;
  name: string;
  isGovernment: boolean;
  type: 'FESTIVAL' | 'ISLAMIC' | 'NATIONAL';
}

export interface SentEmail {
  id: string;
  to: string;
  subject: string;
  body: string;
  sentAt: string;
  status: 'SENT' | 'FAILED' | 'QUEUED';
  provider: string;
}

export interface RelayConfig {
  username: string;
  fromName: string;
  isActive: boolean;
  relayUrl: string;
  resendApiKey?: string;
  useDirectResend?: boolean;
}

export interface OfficeLocation {
  name: string;
  lat: number;
  lng: number;
  radius: number;
}

export interface BlogPost {
  id: string;
  title: string;
  slug: string;
  content: string;
  excerpt: string;
  coverImage: string;
  status: 'DRAFT' | 'PUBLISHED';
  authorId: string;
  authorName: string;
  category: string;
  publishedAt: string;
  created: string;
  updated: string;
  readingTime: number;
}

export interface Tutorial {
  id: string;
  title: string;
  slug: string;
  content: string;
  excerpt: string;
  coverImage: string;
  status: 'DRAFT' | 'PUBLISHED';
  authorName: string;
  displayOrder: number;
  parentId: string;
  category: string;
  publishedAt: string;
  created: string;
  updated: string;
}

export interface Shift {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  lateGracePeriod: number;
  earlyOutGracePeriod: number;
  earliestCheckIn: string;
  autoSessionCloseTime: string;
  workingDays: string[];
  isDefault: boolean;
}

export interface ShiftOverride {
  id: string;
  employeeId: string;
  shiftId: string;
  startDate: string;
  endDate: string;
  reason: string;
}

export interface AppConfig {
  companyName: string;
  timezone: string;
  currency: string;
  dateFormat: string;
  workingDays: string[];
  officeStartTime: string;
  officeEndTime: string;
  lateGracePeriod: number;
  earlyOutGracePeriod: number;
  earliestCheckIn?: string; // HH:mm - Earliest allowed punch-in
  autoSessionCloseTime?: string; // HH:mm - Auto check-out time
  defaultReportRecipient?: string;
  smtp?: RelayConfig;
  overtimeEnabled?: boolean;
  overtimeMinimumMinutes?: number; // Extra time below this is not counted
  overtimeGraceMinutes?: number; // Ignore this many minutes of extra time first
  overtimeRoundingMinutes?: number; // Round counted overtime DOWN to this step
  overtimeMaxMinutesPerDay?: number; // Cap per session; 0 = no cap
  autoAbsentEnabled?: boolean;
  autoAbsentTime?: string; // HH:mm
  officeLocations?: OfficeLocation[];
  allowCheckInWithoutLocation?: boolean; // On unless set to false
  dutyLabel1?: string; // Display label for OFFICE duty type (default "Office")
  dutyLabel2?: string; // Display label for FACTORY duty type (default "Factory")
}

export interface RegistrationData {
  orgName: string;
  adminName: string;
  email: string;
  password: string;
  country: string;
  address?: string;
  logo?: File | null;
}

// Announcement Types
export type AnnouncementPriority = 'NORMAL' | 'URGENT';

export interface Announcement {
  id: string;
  title: string;
  content: string;
  authorId: string;
  authorName: string;
  priority: AnnouncementPriority;
  targetRoles: Role[];
  expiresAt?: string;
  organizationId: string;
  created: string;
  updated: string;
}

// --- Notifications ---------------------------------------------------------
// The contract lives in docs/NOTIFICATIONS.md. Wire format is snake_case; the
// client maps everything to the camelCase shapes below.

export type NotificationType =
  | 'ANNOUNCEMENT'
  | 'LEAVE'
  | 'ATTENDANCE'
  | 'REVIEW'
  | 'SYSTEM'
  | 'NEW_REGISTRATION'
  | 'UPGRADE_REQUEST';

export type NotificationPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

/** HH:MM wall-clock window; crossing midnight (start > end) is supported. */
export interface QuietHours {
  start: string;
  end: string;
}

export interface AppNotification {
  id: string;
  organizationId: string;
  userId: string;
  type: NotificationType;
  title: string;
  message?: string;
  isRead: boolean;
  /** When the row was marked read; cleared when marked unread. */
  readAt?: string | null;
  priority: NotificationPriority;
  referenceId?: string | null;
  referenceType?: string | null;
  actionUrl?: string | null;
  metadata?: Record<string, any> | null;
  created: string;
  updated: string;
  // Present only on organization-wide admin queries (all=1).
  recipientName?: string;
  recipientEmail?: string;
  recipientRole?: string;
}

export interface NotificationPage {
  data: AppNotification[];
  page: { nextCursor: string | null; hasMore: boolean; limit: number };
  unreadCount: number;
  /** Number of rows matching the current filters. */
  total: number;
}

export interface NotificationCounts {
  total: number;
  unread: number;
  byType: Partial<Record<NotificationType, number>>;
  unreadByType: Partial<Record<NotificationType, number>>;
}

export interface NotificationStatsDay {
  date: string;
  count: number;
}

export interface NotificationStats {
  total: number;
  unread: number;
  today: number;
  last7d: NotificationStatsDay[];
  byType: Partial<Record<NotificationType, number>>;
  recipients: number;
}

/** Org-level config shown next to the user's own preferences. */
export interface OrgNotificationContext {
  quietHours: QuietHours | null;
  enabledTypes: NotificationType[];
}

export interface NotificationPreferencesResponse {
  prefs: UserNotificationPreferences;
  org: OrgNotificationContext;
}

// Notification Config Types
export interface OrgNotificationConfig {
  /** Automatic-event types that create notifications for the org.
   *  - missing settings key → server defaults to the five standard types
   *  - explicit empty array → NO automatic types are enabled (deliberate
   *    admin choice; manual ADMIN/HR sends are never gated by this list) */
  enabledTypes: NotificationType[];
  /** null = quiet hours disabled. HH:mm org-local wall clock. */
  quietHours: QuietHours | null;
}

export interface UserNotificationPreferences {
  mutedTypes: NotificationType[];
  /** null = inherit org quiet hours; false = explicitly off; object = custom. */
  quietHours: QuietHours | null | false;
  /** Show transient in-app toasts for live arrivals. */
  toasts: boolean;
}

/** Wire payload used by the admin send console. */
export interface SendNotificationPayload {
  userId: string;
  type: NotificationType;
  title: string;
  message?: string;
  priority?: NotificationPriority;
  actionUrl?: string | null;
  metadata?: Record<string, any> | null;
}

export interface SendBulkNotificationPayload {
  userIds: string[];
  type: NotificationType;
  title: string;
  message?: string;
  priority?: NotificationPriority;
  actionUrl?: string | null;
  metadata?: Record<string, any> | null;
}

// Performance Review Types
export type ReviewCycleType = 'MID_YEAR' | 'YEAR_END';
export type ReviewCycleStatus = 'UPCOMING' | 'OPEN' | 'CLOSED' | 'ARCHIVED';
export type ReviewStatus = 'DRAFT' | 'SELF_REVIEW_SUBMITTED' | 'MANAGER_REVIEWED' | 'COMPLETED';
export type CompetencyId = string;
export type HROverallRating = string;

export interface CustomCompetency {
  id: string;
  name: string;
  /** Optional: seeded/default competencies have no description — render defensively. */
  description?: string;
  behaviors: string[];
}

export interface CustomRatingScale {
  min: number;
  max: number;
  labels: { value: number; label: string; color: string }[];
}

export interface OrgReviewConfig {
  competencies: CustomCompetency[];
  ratingScale: CustomRatingScale;
  overallRatings: { value: string; label: string; color: string }[];
}

export interface CustomLeaveType {
  id: string;
  name: string;
  color: string;
  hasBalance: boolean;
}

export interface ReviewCycle {
  id: string;
  name: string;
  cycleType: ReviewCycleType;
  startDate: string;
  endDate: string;
  reviewStartDate: string;
  reviewEndDate: string;
  activeCompetencies: string[];
  isActive: boolean;
  status: ReviewCycleStatus;
  organizationId: string;
}

export interface CompetencyRating {
  competencyId: string;
  rating: number;
  comment: string;
}

export interface AttendanceSummary {
  totalWorkingDays: number;
  presentDays: number;
  lateDays: number;
  absentDays: number;
  earlyOutDays: number;
  attendancePercentage: number;
}

// Per-employee summary row for the Employee Summary Report
export interface EmployeeAttendanceSummary {
  employeeId: string;
  employeeName: string;
  department: string;
  designation: string;
  totalWorkingDays: number;
  presentDays: number;
  absentDays: number;
  lateDays: number;
  leaveDays: number;
  halfDays: number;
  attendancePercentage: number;
}

export interface LeaveSummary {
  typeBreakdown: Record<string, number>;
  totalLeaveDays: number;
  // Legacy fields for backward compat with old reviews
  annualLeaveTaken?: number;
  casualLeaveTaken?: number;
  sickLeaveTaken?: number;
  unpaidLeaveTaken?: number;
}

export interface PerformanceReview {
  id: string;
  employeeId: string;
  employeeName: string;
  cycleId: string;
  lineManagerId?: string;
  managerName?: string;
  status: ReviewStatus;
  submittedAt?: string;
  managerReviewedAt?: string;
  completedAt?: string;
  // Self-assessment ratings
  selfRatings: CompetencyRating[];
  // Manager ratings
  managerRatings: CompetencyRating[];
  // Attendance summary
  attendanceSummary: AttendanceSummary;
  // Leave summary
  leaveSummary: LeaveSummary;
  // HR finalization
  hrFinalRemarks?: string;
  hrOverallRating?: HROverallRating;
  finalizedBy?: string;
  organizationId: string;
}
