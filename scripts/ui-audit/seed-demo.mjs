#!/usr/bin/env node
/**
 * Seeds a realistic, deliberately wide-and-long demo dataset into an isolated
 * audit database so every table, card and list is exercised at full length.
 * Safe to re-run: every row it creates is tagged @gw.demo and removed first.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const require = createRequire(path.join(ROOT, 'server', 'package.json'));
const { Client } = require('pg');
const bcrypt = require('bcryptjs');

const URL = process.env.DATABASE_URL || 'postgres://gracewood:gracewood@localhost:5432/fieldmark_ui_audit';

const PEOPLE = [
  { name: 'Bhuvaneshwari Venkataramanan', role: 'MANAGER', designation: 'Senior CNC Operator and Fabrication Supervisor', department: 'CNC & Fabrication', emp: 'GW-101', team: 0, mobile: '+91 98450 11223' },
  { name: 'Rajesh Kumaraswamy Pillai', role: 'TEAM_LEAD', designation: 'Installation Crew Lead', department: 'Installation', emp: 'GW-102', team: 2, mobile: '+91 98450 44556' },
  { name: 'Ananya Krishnamurthy', role: 'HR', designation: 'Human Resources Manager', department: 'Human Resources', emp: 'GW-103', team: 1 },
  { name: 'Mohammed Irfan Sheikh', role: 'EMPLOYEE', designation: 'CNC Machine Operator', department: 'CNC & Fabrication', emp: 'GW-104', team: 0 },
  { name: 'Lakshmi Narayanan Iyer', role: 'EMPLOYEE', designation: 'Senior Carpenter', department: 'CNC & Fabrication', emp: 'GW-105', team: 0 },
  { name: 'Deepa Sundaram', role: 'MANAGER', designation: 'Design Lead', department: 'Design', emp: 'GW-106', team: 1 },
  { name: 'Arjun Bhattacharya', role: 'EMPLOYEE', designation: 'Installer', department: 'Installation', emp: 'GW-107', team: 2 },
  { name: 'Kavya Nair', role: 'EMPLOYEE', designation: 'Finisher', department: 'Finishing', emp: 'GW-108', team: 2 },
  { name: 'Srinivas Rao Guntur', role: 'EMPLOYEE', designation: 'Factory Supervisor', department: 'Operations', emp: 'GW-109', team: 0 },
  { name: 'Priya Darshini Menon', role: 'EMPLOYEE', designation: 'Finance Associate', department: 'Finance', emp: 'GW-110', team: 1 },
  { name: 'Vikram Singh Chauhan', role: 'EMPLOYEE', designation: 'Sales Executive', department: 'Sales', emp: 'GW-111', team: 1 },
  { name: 'Nandini Rajagopalan', role: 'EMPLOYEE', designation: 'Design Associate', department: 'Design', emp: 'GW-112', team: 1 },
  { name: 'Senthil Kumar Murugan', role: 'EMPLOYEE', designation: 'CNC Operator', department: 'CNC & Fabrication', emp: 'GW-113', team: 0 },
  { name: 'Farhana Begum Abdul Rahman', role: 'TEAM_LEAD', designation: 'Finishing Team Lead', department: 'Finishing', emp: 'GW-114', team: 2 },
  { name: 'Ganesh Subramanian', role: 'EMPLOYEE', designation: 'Installer', department: 'Installation', emp: 'GW-115', team: 2 },
  { name: 'Ritu Agarwal', role: 'EMPLOYEE', designation: 'Operations Coordinator', department: 'Operations', emp: 'GW-116', team: 3 },
  { name: 'Hari Prasad Verma', role: 'MANAGEMENT', designation: 'Plant Director', department: 'Operations', emp: 'GW-117', team: 3 },
  { name: 'Meenakshi Sundaresan', role: 'EMPLOYEE', designation: 'Customer Experience Executive', department: 'Sales', emp: 'GW-118', team: 1 },
  { name: 'Abdul Kalam Rasheed', role: 'EMPLOYEE', designation: 'Maintenance Technician', department: 'Operations', emp: 'GW-119', team: 3 },
];

const TEAMS = [
  { name: 'CNC Fabrication Squad — Night Shift', department: 'CNC & Fabrication' },
  { name: 'Design & Client Experience', department: 'Design' },
  { name: 'Installation Crew', department: 'Installation' },
  { name: 'Operations Support', department: 'Operations' },
];

const LEAVE_ROWS = [
  { idx: 4, type: 'ANNUAL', status: 'PENDING_MANAGER', start: 3, days: 3, reason: 'Family function in Madurai — travelling with spouse and children.' },
  { idx: 5, type: 'SICK', status: 'APPROVED', start: -4, days: 2, reason: 'Viral fever, doctor advised two days of rest.' },
  { idx: 6, type: 'CASUAL', status: 'PENDING_HR', start: 5, days: 1, reason: 'Apartment registration appointment.' },
  { idx: 7, type: 'ANNUAL', status: 'APPROVED', start: -10, days: 4, reason: 'Annual family vacation to Coorg.' },
  { idx: 8, type: 'UNPAID', status: 'REJECTED', start: 2, days: 5, reason: 'Personal matter requiring extended travel.' },
  { idx: 9, type: 'MATERNITY', status: 'APPROVED', start: -20, days: 10, reason: 'Maternity leave as per policy.' },
  { idx: 10, type: 'EARNED', status: 'CANCELLED', start: 7, days: 1, reason: 'Plans changed.' },
  { idx: 11, type: 'SICK', status: 'PENDING_MANAGER', start: 1, days: 1, reason: 'Dental procedure scheduled in the morning.' },
];

const ANNOUNCEMENTS = [
  { title: 'Revised shift timings for the CNC fabrication floor starting next Monday', priority: 'URGENT', roles: ['CNC & Fabrication', 'EMPLOYEE', 'TEAM_LEAD'], content: 'Team, the night shift will now begin at 21:30 instead of 22:00 to align with the client delivery window. Please update your commute plans and coordinate handover with the previous shift supervisor.' },
  { title: 'Annual safety training and fire drill — mandatory attendance', priority: 'HIGH', roles: ['EMPLOYEE', 'MANAGER'], content: 'All workshop staff must attend the safety refresher on the first Saturday of next month at 10:00 AM in the main assembly hall. Bring your safety gear.' },
  { title: 'Grace Wood wins the prestigious Craft Excellence Award 2026', priority: 'NORMAL', roles: ['EMPLOYEE', 'MANAGER', 'HR', 'ADMIN'], content: 'We are thrilled to announce that our finishing team has been recognised for outstanding craftsmanship on the Villas at ECR project. Congratulations to everyone involved.' },
  { title: 'Updated leave policy for the new financial year', priority: 'NORMAL', roles: ['EMPLOYEE', 'HR'], content: 'Annual leave accrual increases to 18 days per year, with a carry-forward cap of 5 days. Please review the updated policy document in Settings.' },
  { title: 'Client visit from Singapore — showroom readiness', priority: 'HIGH', roles: ['SALES', 'DESIGN'], content: 'The client delegation arrives Thursday morning. The showroom must be fully staged by Wednesday 6 PM; design and sales teams coordinate with Meenakshi.' },
  { title: 'Payroll processing date moved to the 28th', priority: 'LOW', roles: ['EMPLOYEE'], content: 'This month payroll will be credited on the 28th due to the bank holiday. Queries to Finance.' },
];

const NOTIFICATIONS = [
  { type: 'LEAVE', title: 'Leave request awaiting your approval', message: 'Lakshmi Narayanan Iyer requested 3 days of annual leave starting in two days.', priority: 'HIGH', url: '#/leaves' },
  { type: 'ATTENDANCE', title: 'Late check-in detected', message: 'Senthil Kumar Murugan checked in at 09:47, 37 minutes after the grace period.', priority: 'NORMAL', url: '#/attendance-audit' },
  { type: 'ANNOUNCEMENT', title: 'New announcement: Annual safety training', message: 'All workshop staff must attend the safety refresher next Saturday.', priority: 'HIGH', url: '#/announcements' },
  { type: 'REVIEW', title: 'Performance review submitted by manager', message: 'Deepa Sundaram submitted a review for Nandini Rajagopalan.', priority: 'NORMAL', url: '#/reviews' },
  { type: 'SYSTEM', title: 'Backup completed successfully', message: 'Nightly database backup finished in 42 seconds.', priority: 'LOW', url: '#/system-health' },
  { type: 'ATTENDANCE', title: 'Overtime approval needed', message: 'Farhana Begum has 95 approved-pending overtime minutes for yesterday.', priority: 'HIGH', url: '#/overtime' },
  { type: 'LEAVE', title: 'Final verification required', message: 'Priya Darshini Menon’s casual leave is awaiting HR verification.', priority: 'NORMAL', url: '#/leaves' },
  { type: 'SYSTEM', title: 'New app version available', message: 'FieldMark 1.3.2 is available for installation.', priority: 'LOW', url: '#/settings' },
];

function isoDate(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function timeOn(dateStr, hours, minutes) {
  const t = new Date(dateStr + 'T00:00:00');
  t.setHours(hours, minutes, 0, 0);
  return t.toISOString();
}

async function main() {
  const db = new Client({ connectionString: URL });
  await db.connect();
  const { rows: orgs } = await db.query('select id from organizations order by created limit 1');
  const orgId = orgs[0].id;
  const { rows: adminRows } = await db.query("select id, name from profiles where role = 'ADMIN' order by created limit 1");
  const admin = adminRows[0];
  const { rows: shiftRows } = await db.query('select id from shifts where organization_id = $1 and is_default = true limit 1', [orgId]);
  const shiftId = shiftRows[0] ? shiftRows[0].id : null;

  // Clean previous demo rows.
  const { rows: old } = await db.query("select id from profiles where email like '%@gw.demo'");
  if (old.length) {
    const ids = old.map((r) => r.id);
    await db.query('delete from leaves where employee_id = any($1::text[])', [ids]);
    await db.query('delete from profiles where id = any($1::uuid[])', [ids]);
  }
  await db.query("delete from teams where name like '%· audit%' or name in ('CNC Fabrication Squad — Night Shift','Design & Client Experience','Installation Crew','Operations Support')").catch(() => {});
  await db.query("delete from announcements where content like '%[demo]%'");
  await db.query("delete from notifications where dedupe_key like 'ui-audit-%'");

  // Teams
  const teamIds = [];
  for (const t of TEAMS) {
    const { rows } = await db.query('insert into teams (organization_id, name, department) values ($1,$2,$3) returning id', [orgId, t.name, t.department]);
    teamIds.push(rows[0].id);
  }

  // People
  const hash = await bcrypt.hash('gracewood123', 10);
  const peopleIds = [];
  for (const p of PEOPLE) {
    const email = p.name.toLowerCase().replace(/[^a-z]+/g, '.') + '@gw.demo';
    const { rows } = await db.query(
      `insert into profiles (organization_id, email, password_hash, name, role, status, verified,
         employee_id, designation, department, line_manager_id, team_id, shift_id,
         employment_type, work_type, joining_date, mobile, location)
       values ($1,$2,$3,$4,$5,'ACTIVE',true,$6,$7,$8,$9,$10,$11,'FULL_TIME','ONSITE',$12,$13,$14)
       returning id`,
      [orgId, email, hash, p.name, p.role, p.emp, p.designation, p.department,
       admin.id, teamIds[p.team], shiftId, isoDate(-400), p.mobile || null, 'Chennai, Tamil Nadu'],
    );
    peopleIds.push(rows[0].id);
  }
  // Leads
  await db.query('update teams set leader_id = $1 where id = $2', [peopleIds[0], teamIds[0]]);
  await db.query('update teams set leader_id = $1 where id = $2', [peopleIds[2], teamIds[1]]);
  await db.query('update teams set leader_id = $1 where id = $2', [peopleIds[1], teamIds[2]]);

  // Attendance: 21 days of history for everyone.
  const statuses = ['PRESENT', 'PRESENT', 'PRESENT', 'PRESENT', 'LATE', 'PRESENT', 'EARLY_OUT', 'ABSENT', 'PRESENT', 'LEAVE'];
  let attCount = 0;
  for (let day = 20; day >= 0; day--) {
    const date = isoDate(-day);
    const dow = new Date(date + 'T00:00:00').getDay();
    if (dow === 0) continue; // Sunday off
    for (let i = 0; i < PEOPLE.length; i++) {
      const status = statuses[(i + day) % statuses.length];
      if (status === 'ABSENT' || status === 'LEAVE') {
        await db.query(
          'insert into attendance (organization_id, profile_id, employee_id, employee_name, date, status, remarks) values ($1,$2,$3,$4,$5,$6,$7)',
          [orgId, peopleIds[i], PEOPLE[i].emp, PEOPLE[i].name, date, status, status === 'ABSENT' ? 'No check-in recorded — auto-marked absent by the nightly job.' : 'Approved leave.'],
        );
        attCount++;
        continue;
      }
      const lateMinutes = status === 'LATE' ? 22 + (i % 4) * 7 : 0;
      const earlyMinutes = status === 'EARLY_OUT' ? 34 + (i % 3) * 11 : 0;
      const checkIn = timeOn(date, 8, 30 + lateMinutes);
      const checkOut = timeOn(date, 18, 0 - earlyMinutes);
      const ot = (i % 4 === 0) ? 45 + (day % 3) * 15 : 0;
      const { rows } = await db.query(
        `insert into attendance (organization_id, profile_id, employee_id, employee_name, date, check_in, check_out,
             status, duty_type, location, latitude, longitude, remarks, overtime_status, overtime_approved_minutes, overtime_note)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id`,
        [orgId, peopleIds[i], PEOPLE[i].emp, PEOPLE[i].name, date, checkIn, checkOut, status,
         i % 3 === 0 ? 'Client Site' : 'Workshop',
         i % 3 === 0 ? 'Villas at ECR — Pallikaranai, Chennai' : 'Grace Wood Workshop — Ambattur Industrial Estate',
         13.0502 + i * 0.0007, 80.2062 + i * 0.0006,
         i % 5 === 0 ? 'Completed the day shift handover with the incoming supervisor.' : null,
         ot > 0 ? (i % 2 === 0 ? 'APPROVED' : 'PENDING') : 'PENDING',
         ot > 0 ? ot : null,
         ot > 0 ? 'Client installation ran late due to material delivery delay.' : null],
      );
      attCount++;
      if (i === 0 && day <= 2) {
        for (let p = 0; p < 9; p++) {
          await db.query(
            'insert into location_pings (organization_id, profile_id, employee_id, attendance_id, latitude, longitude, accuracy, address, captured_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
            [orgId, peopleIds[i], PEOPLE[i].emp, rows[0].id, 13.0502 + p * 0.0009, 80.2062 + p * 0.0011, 8 + p, 'Villas at ECR, Pallikaranai, Chennai', timeOn(date, 9, 15 + p * 45)],
          );
        }
      }
    }
  }

  // Leaves
  for (const l of LEAVE_ROWS) {
    const p = PEOPLE[l.idx];
    const start = isoDate(l.start);
    const end = isoDate(l.start + l.days - 1);
    await db.query(
      `insert into leaves (organization_id, employee_id, employee_name, line_manager_id, applied_date, start_date, end_date, total_days, type, reason, status, manager_remarks, approver_remarks, decided_by_name, decided_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [orgId, peopleIds[l.idx], p.name, admin.id, isoDate(l.start - 2), start, end, l.days, l.type, l.reason,
       l.status, l.status === 'PENDING_MANAGER' ? null : 'Approved by the reporting manager.', l.status === 'APPROVED' ? 'Verified against leave balance.' : null,
       l.status.startsWith('PENDING') ? null : 'Grace Wood Admin', l.status.startsWith('PENDING') ? null : new Date().toISOString()],
    );
  }

  // Announcements
  for (const a of ANNOUNCEMENTS) {
    await db.query(
      'insert into announcements (organization_id, author_id, author_name, title, content, priority, target_roles) values ($1,$2,$3,$4,$5,$6,$7)',
      [orgId, admin.id, admin.name, a.title, a.content + ' [demo]', a.priority, a.roles],
    );
  }

  // Notifications
  for (let i = 0; i < NOTIFICATIONS.length; i++) {
    const n = NOTIFICATIONS[i];
    await db.query(
      `insert into notifications (organization_id, user_id, type, title, message, is_read, priority, action_url, dedupe_key, created, read_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() - ($10 || ' hours')::interval, $11)`,
      [orgId, admin.id, n.type, n.title, n.message, i > 4, n.priority, n.url, 'ui-audit-' + i, String(i * 3), i > 4 ? new Date().toISOString() : null],
    );
  }

  console.log('Seeded demo data:', { people: PEOPLE.length, attendance: attCount, teams: TEAMS.length, leaves: LEAVE_ROWS.length, announcements: ANNOUNCEMENTS.length, notifications: NOTIFICATIONS.length });
  await db.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
