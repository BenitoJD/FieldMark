// In-app user guides for the "View Guide" (?) buttons.
// Every slug used by src/components/onboarding/HelpButton.tsx DEFAULT_GUIDE_LINKS
// must have an entry here; unknown slugs fall back to the SPA.

export interface Guide {
  title: string;
  intro: string;
  steps: string[];
  tips?: string[];
}

export const GUIDES: Record<string, Guide> = {
  'welcome-to-openhr': {
    title: 'Welcome to Grace Wood Industry HR',
    intro: 'A quick tour of your everyday tools: attendance with selfie check-in, leave requests, announcements and your profile.',
    steps: [
      'Sign in with your organization email — accounts are created by HR, no self-signup.',
      'The Dashboard is your home screen: leave balance, duty buttons and announcements.',
      'Use My Attendance (or the mobile duty buttons) to check in with a selfie and GPS.',
      'Apply for leave under Leave — track approvals in the same page.',
      'Your name/avatar menu and Settings hold profile info, appearance and password.',
      'The bell icon shows your notifications; Announcements carry company-wide news.',
    ],
    tips: ['Attendance works offline — check-ins queue and sync when you reconnect.'],
  },
  'managing-profile-settings': {
    title: 'Managing Your Profile & Settings',
    intro: 'Update your personal details, change your password and pick a theme.',
    steps: [
      'Open Settings (or Account on mobile) from the menu.',
      'Edit your name, mobile, emergency contact and location in the profile card.',
      'To change your password, fill Current Password plus the new password twice, then press Update My Info.',
      'Pick Light, Dark or System under Appearance — it applies instantly and is remembered.',
    ],
    tips: ['Password changes take effect immediately; other devices stay signed in.'],
  },
  'understanding-attendance-logs': {
    title: 'Understanding Attendance Logs',
    intro: 'Every workday is consolidated into one record: first punch in, last punch out.',
    steps: [
      'Open My Attendance to see your own history; admins see everyone under Attendance Audit.',
      'Each row shows the date, status (Present, Late, Early Out, Absent, Leave), times and duty location.',
      'Use the search box to filter by name, date or status; LATEST/OLDEST flips the order.',
      'Tap a record to open its detail view: selfie, GPS trail and location.',
    ],
  },
  'attendance-admin-audit': {
    title: 'Attendance Audit (Admin/HR)',
    intro: 'Organization-wide tracking with manual corrections for missed or wrong punches.',
    steps: [
      'Attendance Audit lists every day, grouped newest first, with status badges.',
      'Search by name/date/status; filter by employee or department.',
      'Tap any record to open Modify Audit Record: selfie, GPS trail, punch times, status.',
      'The status is calculated from the saved shift and check-in as soon as the record opens. Recalculate Status previews a different shift start/grace; neither change is saved until you press Save Corrections.',
      'Mark Absent creates a manual absence for someone who never punched in.',
      'Use Delete Record to remove a wrong record — you will be asked to confirm.',
    ],
    tips: ['Calculation Parameters (shift start/end, grace) only preview the result; they are not stored on the record.'],
  },
  'how-to-clock-in-and-out': {
    title: 'How to Clock In and Out',
    intro: 'Selfie + GPS check-in from your phone or browser.',
    steps: [
      'On the dashboard pick your duty type: Client Site or Workshop.',
      'Allow camera and location access when prompted.',
      'Hold the phone so your face is inside the frame — wait for "Face ready".',
      'Wait for the GPS badge to resolve, add optional remarks, then press CHECK IN.',
      'At the end of the day the button becomes CHECK OUT — repeat to close your session.',
      'No internet? The check-in queues locally and syncs automatically when you reconnect.',
    ],
    tips: ['Punching in after your shift grace window marks the day LATE automatically.'],
  },
  'how-to-apply-for-leave': {
    title: 'How to Apply for Leave',
    intro: 'Requests route to your line manager first, then HR for the final approval.',
    steps: [
      'Open Leave and press Apply Leave.',
      'Pick the leave type — the form shows your remaining balance for it.',
      'Choose start and end dates; the app validates the range and shows net days.',
      'Write a short reason (medical certificate? mention it) and submit.',
      'Track the status in My Application History: Pending → Approved/Rejected, with remarks.',
    ],
    tips: ['Pending requests show in your manager\'s approval hub and in the HR queue.'],
  },
  'leave-approval-for-managers': {
    title: 'Leave Approvals for Managers',
    intro: 'Your team\'s requests land in the Manager Approval Hub.',
    steps: [
      'Open Leave — pending requests from your direct reports appear in the hub.',
      'Open a request to see the dates, balance and the employee\'s reason.',
      'Approve or Reject and add remarks — the employee sees them in their history.',
      'Approved requests are forwarded to HR for the final, balance-deducting approval.',
    ],
    tips: ['Team leave history below shows every decision from the last 6 months.'],
  },
  'leave-approval-for-hr': {
    title: 'Leave Approvals for HR',
    intro: 'HR administrates every request and gives the final approval.',
    steps: [
      'Pending Approval lists manager-approved requests waiting for HR verification.',
      'Review shows the full trail: employee reason, manager decision, balance impact.',
      'Approve to deduct the balance, or Decline with a compliance note.',
      'All Leaves tab lets you search, edit or delete any record — deletions ask for confirmation.',
      'Create Leave records a request on behalf of an employee (e.g. phoned-in sick leave).',
    ],
    tips: ['HR can override a manager\'s decision in case of policy violations.'],
  },
  'understanding-leave-policies': {
    title: 'Understanding Leave Policies',
    intro: 'Global defaults plus per-employee overrides.',
    steps: [
      'Organization → Leaves holds the global ANNUAL / CASUAL / SICK quotas and grace rules.',
      'Add Custom Policy sets a personal quota for one employee (e.g. contractual extra days).',
      'Overrides win over global defaults; balances reset per fiscal year.',
      'Approved leaves deduct from the balance; pending requests do not.',
    ],
  },
  'announcements-guide': {
    title: 'Announcements',
    intro: 'Company-wide news, targeted by role.',
    steps: [
      'Announcements lists everything published to you, urgent ones first.',
      'Admins press NEW to compose: title, content, Normal/Urgent priority.',
      'Target Roles limits visibility — leave it empty to reach everyone.',
      'Optional expiry date hides the post automatically after that day.',
      'Edit or delete your own posts from the card menu.',
    ],
  },
  'notifications-guide': {
    title: 'Notifications',
    intro: 'In-app alerts for announcements, leave decisions and attendance.',
    steps: [
      'The bell icon shows your unread notifications; the panel links to all announcements.',
      'Admins send notifications from the Notifications page: everyone, a role, or specific people.',
      'Filter by type or search by title; delete old entries individually.',
      'Types covered: Announcements, Leave, Attendance, Reviews, System.',
    ],
  },
  'notification-settings': {
    title: 'Notification Settings',
    intro: 'Organization-level defaults for what triggers alerts and how often they digest.',
    steps: [
      'Organization → Notifications enables or disables each notification type.',
      'Email Digest Frequency: Immediate, Daily or Weekly.',
      'Quiet Hours optionally silences alerts during the night.',
    ],
  },
  'managing-employees': {
    title: 'Managing Employees',
    intro: 'The Team Directory is the admin console for all personnel accounts.',
    steps: [
      'Provision New User creates an account with an initial password — share it securely.',
      'The pencil icon opens Modify Account: role, team, shift, department and password reset.',
      'Offboard revokes login immediately and marks the account inactive (recoverable).',
      'Delete permanently removes the account and its records — it asks for confirmation.',
      'CSV and PDF export the filtered directory; Depts narrows what gets exported.',
    ],
    tips: ['Deactivated accounts can be reactivated anytime from the same card.'],
  },
  'setting-up-organization': {
    title: 'Setting Up Your Organization',
    intro: 'One-time structure and policy configuration.',
    steps: [
      'Structure: departments and designations your people belong to.',
      'Teams: create teams, assign a lead and members — the lead approves leave first.',
      'Placement: office locations (geofences) used to validate check-ins.',
      'Shifts: shift windows, grace periods and the default shift.',
      'Policies: leave quotas, holidays, notification defaults and system identity.',
      'The dashboard checklist tracks your progress through these steps.',
    ],
  },
  'generating-reports': {
    title: 'Generating Reports',
    intro: 'Attendance summaries and detailed record exports.',
    steps: [
      'Pick a period preset (This Week/Month/Year, Last Month/Year) or a custom range.',
      'Narrow by department and employee scope; the Live Preview updates as you change filters.',
      'CSV Export downloads a spreadsheet; PDF Export a print-ready document.',
      'Employee Summary aggregates per person; Detail Records lists every punch.',
    ],
  },
  'performance-review-self-assessment': {
    title: 'Your Performance Review',
    intro: 'Self-assessment opens when HR starts a review cycle.',
    steps: [
      'When a cycle is active, My Performance Review shows your review form.',
      'Rate yourself on each competency and add supporting notes.',
      'Submit before the deadline — your manager rates you afterwards.',
      'The final result and remarks appear on the same page once calibration closes.',
    ],
  },
  'performance-review-for-managers': {
    title: 'Performance Reviews for Managers',
    intro: 'Rate your direct reports during an active cycle.',
    steps: [
      'Open Performance — your reports with pending assessments are listed.',
      'Review each person\'s self-assessment, then add your ratings and comments.',
      'Submit before the HR calibration deadline.',
    ],
  },
  'performance-review-hr-calibration': {
    title: 'HR Review Calibration',
    intro: 'HR owns cycles, settings and the final calibration.',
    steps: [
      'Create Review Cycle defines the period, when it opens and the deadline.',
      'Review Settings tunes the rating scale and competencies.',
      'During calibration HR reviews manager submissions and publishes results.',
    ],
  },
  'theme-customization': {
    title: 'Theme Customization',
    intro: 'Light, dark or follow-the-system.',
    steps: [
      'The moon/sun icon in the header toggles instantly.',
      'Settings → Appearance sets your persistent preference (Light / Dark / System).',
    ],
  },
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const renderGuideHtml = (guide: Guide, slug: string): string => {
  const steps = guide.steps.map(s => `<li>${esc(s)}</li>`).join('\n');
  const tips = guide.tips?.length
    ? `<div class="tips"><strong>Tip:</strong> ${guide.tips.map(esc).join(' · ')}</div>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(guide.title)} — Grace Wood Industry HR</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; background: #f1f5f9; color: #1e293b; line-height: 1.6; }
  .wrap { max-width: 720px; margin: 0 auto; padding: 32px 20px 64px; }
  .brand { display: flex; align-items: center; gap: 12px; margin-bottom: 28px; }
  .logo { width: 44px; height: 44px; border-radius: 50%; background: #f5efe0; display: grid; place-items: center; font-weight: 800; color: #8a5a2b; font-size: 18px; letter-spacing: -0.5px; }
  .brand small { display: block; color: #64748b; font-size: 11px; text-transform: uppercase; letter-spacing: 0.2em; }
  .card { background: #fff; border-radius: 18px; padding: 30px 32px; box-shadow: 0 8px 30px rgba(15, 23, 42, 0.08); }
  h1 { margin: 0 0 8px; font-size: 26px; color: #0f172a; }
  .intro { color: #475569; margin: 0 0 22px; }
  ol { margin: 0 0 20px; padding-left: 22px; }
  li { margin-bottom: 10px; }
  li::marker { color: #6366f1; font-weight: 700; }
  .tips { background: #eef2ff; border-radius: 12px; padding: 14px 16px; color: #3730a3; font-size: 14px; }
  a.back { display: inline-block; margin-top: 26px; color: #4f46e5; text-decoration: none; font-weight: 600; }
  a.back:hover { text-decoration: underline; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="brand">
      <div class="logo">GW</div>
      <div><strong>Grace Wood Industry</strong><small>Personnel Gateway</small></div>
    </div>
    <div class="card">
      <h1>${esc(guide.title)}</h1>
      <p class="intro">${esc(guide.intro)}</p>
      <ol>${steps}</ol>
      ${tips}
      <a class="back" href="/">← Back to the app</a>
    </div>
  </div>
  <!-- guide: ${esc(slug)} -->
</body>
</html>`;
};
