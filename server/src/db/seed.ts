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

const REVIEW_CONFIG = {
  ratingScale: [
    { value: 1, label: 'Needs Improvement', color: 'bg-rose-500' },
    { value: 2, label: 'Below Expectations', color: 'bg-orange-500' },
    { value: 3, label: 'Meets Expectations', color: 'bg-amber-500' },
    { value: 4, label: 'Exceeds Expectations', color: 'bg-emerald-500' },
    { value: 5, label: 'Outstanding', color: 'bg-primary' },
  ],
  competencies: [
    { id: 'AGILITY', name: 'Agility', behaviors: ['Transparency in change', 'Involving others in decisions', 'Building flexible teams', 'Making timely decisions'] },
    { id: 'COLLABORATION', name: 'Collaboration', behaviors: ['Knowledge sharing', 'Strengthening networks', 'Welcoming diversity of opinion', 'Building trust'] },
    { id: 'CRAFTSMANSHIP', name: 'Craftsmanship', behaviors: ['Attention to detail', 'Material care', 'Finish quality', 'Safety discipline'] },
    { id: 'CUSTOMER_FOCUS', name: 'Customer Focus', behaviors: ['Client communication', 'Delivery reliability', 'After-sales care', 'Expectation setting'] },
    { id: 'INNOVATION', name: 'Innovation Mindset', behaviors: ['New techniques', 'Design iteration', 'Problem solving', 'Continuous improvement'] },
    { id: 'DEVELOPING_OTHERS', name: 'Developing Others', behaviors: ['Coaching juniors', 'Delegation', 'Feedback culture', 'Skill transfer'] },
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

  console.log('[seed] done.');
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
