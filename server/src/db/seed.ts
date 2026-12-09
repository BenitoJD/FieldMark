/**
 * Seed script — creates the Grace Wood Industry organization, the bootstrap
 * admin account, default settings and the default shift.
 *
 * Run: npm run seed   (from server/)
 * Idempotent: skips whatever already exists.
 */
import bcrypt from 'bcryptjs';
import { pool, query, initSchema, resetOrgCache } from '../db';
import { env } from '../env';

const DEPARTMENTS = [
  'CNC & Fabrication', 'Design', 'Finishing', 'Installation',
  'Human Resources', 'Finance', 'Sales', 'Operations',
];

const DESIGNATIONS = [
  'CNC Operator', 'Senior Carpenter', 'Finisher', 'Installer',
  'Design Lead', 'HR Manager', 'Operations Lead', 'Finance Associate',
  'Sales Executive', 'Factory Supervisor',
];

const LEAVE_TYPES = [
  { id: 'ANNUAL', name: 'Annual Leave', color: 'bg-primary', hasBalance: true },
  { id: 'CASUAL', name: 'Casual Leave', color: 'bg-emerald-500', hasBalance: true },
  { id: 'SICK', name: 'Sick Leave', color: 'bg-rose-500', hasBalance: true },
  { id: 'MATERNITY', name: 'Maternity Leave', color: 'bg-pink-500', hasBalance: false },
  { id: 'PATERNITY', name: 'Paternity Leave', color: 'bg-indigo-500', hasBalance: false },
  { id: 'EARNED', name: 'Earned Leave', color: 'bg-amber-500', hasBalance: false },
  { id: 'UNPAID', name: 'Unpaid Leave', color: 'bg-slate-500', hasBalance: false },
];

const APP_CONFIG = {
  companyName: env.orgName,
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  dateFormat: 'DD/MM/YYYY',
  workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  officeStartTime: '09:00',
  officeEndTime: '18:00',
  lateGracePeriod: 10,
  earlyOutGracePeriod: 15,
  defaultReportRecipient: '',
  overtimeEnabled: true,
  overtimeMinimumMinutes: 30,
  overtimeGraceMinutes: 0,
  overtimeRoundingMinutes: 15,
  overtimeMaxMinutesPerDay: 240,
  dutyLabel1: 'Client Site',
  dutyLabel2: 'Workshop',
};

const LEAVE_POLICY = {
  ANNUAL: 15, CASUAL: 10, SICK: 14,
};

const NOTIFICATION_CONFIG = {
  enabledTypes: ['ANNOUNCEMENT', 'LEAVE', 'ATTENDANCE', 'REVIEW', 'SYSTEM'],
  digestFrequency: 'IMMEDIATE',
  quietHours: null,
};

/**
 * Short descriptions for the seeded competencies. The Review Settings screen
 * renders comp.description, so the field is REQUIRED (omitting it blanked the
 * whole app with "Cannot read properties of undefined (reading 'slice')").
 * backfillSettings() reuses this map to repair rows seeded before it existed.
 */
const COMPETENCY_DESCRIPTIONS: Record<string, string> = {
  AGILITY: 'Adapts quickly to changing priorities and drives transparent change management.',
  COLLABORATION: 'Works effectively across teams, shares knowledge, and builds trust.',
  CRAFTSMANSHIP: 'Takes pride in detail, material care and finish quality on every job.',
  CUSTOMER_FOCUS: 'Understands and anticipates customer needs to deliver exceptional value.',
  INNOVATION: 'Encourages experimentation, embraces new ideas, and drives creative solutions.',
  DEVELOPING_OTHERS: 'Invests in the growth of team members through coaching, feedback, and development opportunities.',
};

const DEFAULT_OVERALL_RATINGS = [
  { value: 'EXCELLENT', label: 'Excellent', color: 'bg-green-500' },
  { value: 'VERY_GOOD', label: 'Very Good', color: 'bg-blue-500' },
  { value: 'GOOD', label: 'Good', color: 'bg-yellow-500' },
  { value: 'NEEDS_IMPROVEMENT', label: 'Needs Improvement', color: 'bg-orange-500' },
  { value: 'UNSATISFACTORY', label: 'Unsatisfactory', color: 'bg-red-500' },
];

const DEFAULT_RATING_LABELS = [
  { value: 1, label: 'Needs Improvement', color: 'bg-rose-500' },
  { value: 2, label: 'Below Expectations', color: 'bg-orange-500' },
  { value: 3, label: 'Meets Expectations', color: 'bg-amber-500' },
  { value: 4, label: 'Exceeds Expectations', color: 'bg-emerald-500' },
  { value: 5, label: 'Outstanding', color: 'bg-primary' },
];

const REVIEW_CONFIG = {
  // Canonical OrgReviewConfig shape (matches the client type): ratingScale is
  // an object with min/max/labels (it used to be a bare array) and
  // overallRatings was missing entirely — that legacy shape crashed the HR
  // Review Settings screen.
  ratingScale: {
    min: 1,
    max: 5,
    labels: DEFAULT_RATING_LABELS,
  },
  overallRatings: DEFAULT_OVERALL_RATINGS,
  competencies: [
    { id: 'AGILITY', name: 'Agility', description: COMPETENCY_DESCRIPTIONS.AGILITY, behaviors: ['Transparency in change', 'Involving others in decisions', 'Building flexible teams', 'Making timely decisions'] },
    { id: 'COLLABORATION', name: 'Collaboration', description: COMPETENCY_DESCRIPTIONS.COLLABORATION, behaviors: ['Knowledge sharing', 'Strengthening networks', 'Welcoming diversity of opinion', 'Building trust'] },
    { id: 'CRAFTSMANSHIP', name: 'Craftsmanship', description: COMPETENCY_DESCRIPTIONS.CRAFTSMANSHIP, behaviors: ['Attention to detail', 'Material care', 'Finish quality', 'Safety discipline'] },
    { id: 'CUSTOMER_FOCUS', name: 'Customer Focus', description: COMPETENCY_DESCRIPTIONS.CUSTOMER_FOCUS, behaviors: ['Client communication', 'Delivery reliability', 'After-sales care', 'Expectation setting'] },
    { id: 'INNOVATION', name: 'Innovation Mindset', description: COMPETENCY_DESCRIPTIONS.INNOVATION, behaviors: ['New techniques', 'Design iteration', 'Problem solving', 'Continuous improvement'] },
    { id: 'DEVELOPING_OTHERS', name: 'Developing Others', description: COMPETENCY_DESCRIPTIONS.DEVELOPING_OTHERS, behaviors: ['Coaching juniors', 'Delegation', 'Feedback culture', 'Skill transfer'] },
  ],
};

async function upsertSetting(orgId: string, key: string, value: unknown): Promise<void> {
  await query(
    `insert into settings (organization_id, key, value)
     values ($1, $2, $3)
     on conflict (organization_id, key) do nothing`,
    [orgId, key, JSON.stringify(value)],
  );
}

/** Seed everything; safe to call repeatedly. Used by CLI and app bootstrap. */
export async function seedAll(): Promise<void> {

  // 1. Organization
  let orgId: string | undefined;
  const existingOrg = await query<{ id: string }>('select id from organizations order by created limit 1');
  if (existingOrg.rows.length > 0) {
    orgId = existingOrg.rows[0].id;
    console.log(`[seed] organization exists: ${orgId}`);
  } else {
    const inserted = await query<{ id: string }>(
      `insert into organizations (name, country, address, timezone)
       values ($1, 'IN', $2, $3) returning id`,
      [env.orgName, 'Grace Wood Industry', APP_CONFIG.timezone],
    );
    orgId = inserted.rows[0].id;
    console.log(`[seed] created organization: ${env.orgName} (${orgId})`);
  }

  // 2. Bootstrap admin
  const admin = await query('select id from profiles where lower(email) = lower($1) limit 1', [env.seedAdminEmail]);
  if (admin.rows.length > 0) {
    console.log(`[seed] admin exists: ${env.seedAdminEmail}`);
  } else {
    const hash = await bcrypt.hash(env.seedAdminPassword, 10);
    const empId = `GW-${String(Math.floor(Math.random() * 9000) + 1000)}`;
    await query(
      `insert into profiles
         (organization_id, email, password_hash, name, role, status, verified,
          employee_id, designation, department, joining_date)
       values ($1, $2, $3, $4, 'ADMIN', 'ACTIVE', true, $5, 'HR Manager', 'Human Resources', current_date)`,
      [orgId, env.seedAdminEmail.toLowerCase(), hash, 'Grace Wood Admin', empId],
    );
    console.log(`[seed] created admin ${env.seedAdminEmail} (password from SEED_ADMIN_PASSWORD)`);
  }

  // 3. Default settings
  await upsertSetting(orgId!, 'app_config', APP_CONFIG);
  await upsertSetting(orgId!, 'departments', DEPARTMENTS);
  await upsertSetting(orgId!, 'designations', DESIGNATIONS);
  await upsertSetting(orgId!, 'leave_types', LEAVE_TYPES);
  await upsertSetting(orgId!, 'leave_policy', LEAVE_POLICY);
  await upsertSetting(orgId!, 'notification_config', NOTIFICATION_CONFIG);
  await upsertSetting(orgId!, 'review_config', REVIEW_CONFIG);
  await upsertSetting(orgId!, 'onboarding_status', { completed: false, steps: {} });
  console.log('[seed] settings ensured (app_config, departments, designations, leave_types, leave_policy, notification_config, review_config, onboarding_status)');

  // 4. Default shift
  const shift = await query('select id from shifts where organization_id = $1 and is_default = true limit 1', [orgId!]);
  if (shift.rows.length === 0) {
    await query(
      `insert into shifts (organization_id, name, start_time, end_time, late_grace_period,
                           early_out_grace_period, earliest_check_in, auto_session_close_time,
                           working_days, is_default)
       values ($1, 'General Shift', '09:00', '18:00', 10, 15, '06:00', '23:59',
               $2, true)`,
      [orgId, APP_CONFIG.workingDays.map(d => d.slice(0, 3).toUpperCase())],
    );
    console.log('[seed] created default shift "General Shift" 09:00-18:00');
  } else {
    console.log('[seed] default shift exists');
  }

  // Repair rows seeded by older versions (competency descriptions, config shape).
  await backfillSettings();

  console.log('[seed] done.');
}

// ── idempotent settings backfills ───────────────────────────────────────────
// Settings rows are created once (upsertSetting does nothing on conflict), so
// databases seeded by an older version keep stale shapes forever. These
// backfills repair them in place on every boot; they are no-ops once applied.

/** Bring notification_config into the canonical {enabledTypes, digestFrequency, quietHours} shape. */
function normalizeNotificationConfig(raw: any): { value: any; changed: boolean } {
  const base = NOTIFICATION_CONFIG;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { value: { ...base }, changed: true };
  }
  const enabledTypes = Array.isArray(raw.enabledTypes) && raw.enabledTypes.length > 0
    ? raw.enabledTypes.filter((t: unknown) => typeof t === 'string')
    : [...base.enabledTypes];
  const digestCandidate = raw.digestFrequency ?? raw.emailDigestFrequency ?? base.digestFrequency;
  const digestFrequency = ['IMMEDIATE', 'DAILY', 'WEEKLY', 'OFF'].includes(digestCandidate)
    ? digestCandidate
    : base.digestFrequency;
  const timePattern = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
  let quietHours: { start: string; end: string } | null = null;
  if (raw.quietHours && typeof raw.quietHours === 'object' && raw.quietHours.start && raw.quietHours.end) {
    quietHours = { start: String(raw.quietHours.start), end: String(raw.quietHours.end) };
  } else if (raw.quietHoursEnabled === true) {
    // Old UI shape: quietHoursEnabled + quietHoursStart/quietHoursEnd.
    quietHours = {
      start: timePattern.test(String(raw.quietHoursStart ?? '')) ? String(raw.quietHoursStart) : '22:00',
      end: timePattern.test(String(raw.quietHoursEnd ?? '')) ? String(raw.quietHoursEnd) : '07:00',
    };
  }
  const value = { enabledTypes, digestFrequency, quietHours };
  const extraKeys = Object.keys(raw).filter(k => !['enabledTypes', 'digestFrequency', 'quietHours'].includes(k));
  const changed =
    JSON.stringify(enabledTypes) !== JSON.stringify(raw.enabledTypes ?? null) ||
    raw.digestFrequency !== digestFrequency ||
    JSON.stringify(raw.quietHours ?? null) !== JSON.stringify(quietHours) ||
    extraKeys.length > 0;
  return { value, changed };
}

/**
 * Normalise legacy review_config rows to the canonical OrgReviewConfig shape:
 * competency descriptions, ratingScale as { min, max, labels } (it used to be
 * a bare array) and the overallRatings list (missing entirely in old rows).
 * Review Settings crashed on both legacy shapes.
 */
function backfillReviewConfig(raw: any): { value: any; changed: boolean } {
  if (!raw || typeof raw !== 'object') return { value: raw, changed: false };
  let changed = false;
  const next: any = { ...raw };

  if (Array.isArray(raw.competencies)) {
    next.competencies = raw.competencies.map((comp: any) => {
      if (!comp || typeof comp !== 'object') return comp;
      if (typeof comp.description === 'string' && comp.description.trim() !== '') return comp;
      const byName = String(comp.name ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, '_');
      const description = COMPETENCY_DESCRIPTIONS[comp.id]
        ?? COMPETENCY_DESCRIPTIONS[byName]
        ?? ('Key competency: ' + String(comp.name ?? comp.id ?? 'performance') + '.');
      changed = true;
      return { ...comp, description };
    });
  }

  if (Array.isArray(raw.ratingScale)) {
    const labels = raw.ratingScale.filter((l: any) => l && typeof l.value === 'number' && typeof l.label === 'string');
    next.ratingScale = {
      min: 1,
      max: Math.max(5, ...labels.map((l: any) => Number(l.value) || 0)),
      labels: labels.length > 0 ? labels : DEFAULT_RATING_LABELS,
    };
    changed = true;
  } else if (!raw.ratingScale || typeof raw.ratingScale !== 'object' || !Array.isArray(raw.ratingScale.labels)) {
    next.ratingScale = { min: 1, max: 5, labels: DEFAULT_RATING_LABELS };
    changed = true;
  }

  if (!Array.isArray(raw.overallRatings) || raw.overallRatings.length === 0) {
    next.overallRatings = DEFAULT_OVERALL_RATINGS;
    changed = true;
  }

  return { value: next, changed };
}

/**
 * Repair stale settings rows in place (review_config competency descriptions,
 * notification_config shape). Idempotent — safe to call on every boot.
 */
export async function backfillSettings(): Promise<void> {
  const { rows: orgs } = await query<{ id: string }>('select id from organizations');
  for (const org of orgs) {
    const { rows } = await query<{ id: string; key: string; value: string | null }>(
      "select id, key, value from settings where organization_id = $1 and key in ('review_config', 'notification_config')",
      [org.id],
    );
    for (const row of rows) {
      if (!row.value) continue;
      let parsed: any;
      try { parsed = JSON.parse(row.value); } catch { continue; }
      const result = row.key === 'review_config'
        ? backfillReviewConfig(parsed)
        : normalizeNotificationConfig(parsed);
      if (!result.changed) continue;
      await query('update settings set value = $2 where id = $1', [row.id, JSON.stringify(result.value)]);
      console.log('[seed] backfilled settings key: ' + row.key);
    }
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('[seed] failed:', err);
    process.exit(1);
  });
}

async function main(): Promise<void> {
  await initSchema();
  resetOrgCache();
  await seedAll();
  await pool.end();
}
