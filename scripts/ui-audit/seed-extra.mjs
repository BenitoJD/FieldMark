import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const require = createRequire(path.join(ROOT, 'server', 'package.json'));
const { Client } = require('pg');
const db = new Client({ connectionString: process.env.DATABASE_URL || 'postgres://gracewood:gracewood@localhost:5432/fieldmark_ui_audit' });
await db.connect();
const { rows: orgs } = await db.query('select id from organizations limit 1');
const orgId = orgs[0].id;
const { rows: admins } = await db.query("select id, name, employee_id from profiles where role='ADMIN' limit 1");
const admin = admins[0];
const { rows: emps } = await db.query("select id, name, designation, department, employee_id from profiles where email like '%@gw.demo' order by name limit 8");

function iso(offset) { const d = new Date(); d.setDate(d.getDate() + offset); return d.toISOString().slice(0, 10); }
function ts(date, h, m) { const d = new Date(date + 'T00:00:00'); d.setHours(h, m, 0, 0); return d.toISOString(); }

// Admin attendance so "My Attendance" has real rows + a detail modal with pings.
await db.query("delete from attendance where employee_id = $1 and date >= current_date - interval '30 days'", [admin.employee_id]);
let adminAtt = 0;
for (let day = 12; day >= 0; day--) {
  const date = iso(-day);
  if (new Date(date + 'T00:00:00').getDay() === 0) continue;
  const status = day === 0 ? 'PRESENT' : ['PRESENT', 'PRESENT', 'LATE', 'PRESENT', 'EARLY_OUT'][day % 5];
  const late = status === 'LATE' ? 26 : 0;
  const early = status === 'EARLY_OUT' ? 42 : 0;
  const { rows } = await db.query(
    `insert into attendance (organization_id, profile_id, employee_id, employee_name, date, check_in, check_out, status, duty_type, location, latitude, longitude, remarks, overtime_status, overtime_approved_minutes, overtime_note)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id`,
    [orgId, admin.id, admin.employee_id, admin.name, date, ts(date, 9, late), ts(date, 14, 30 - early), status,
     day % 2 ? 'Client Site' : 'Workshop', day % 2 ? 'Villas at ECR — Pallikaranai, Chennai' : 'Grace Wood Workshop — Ambattur Industrial Estate',
     13.0502, 80.2062, day === 2 ? 'Left early for a supplier meeting at the Guindy yard.' : null,
     day === 1 ? 'APPROVED' : 'PENDING', day === 1 ? 45 : null, day === 1 ? 'Extended client handover.' : null],
  );
  adminAtt++;
  if (day === 2) {
    for (let p = 0; p < 7; p++) {
      await db.query(
        'insert into location_pings (organization_id, profile_id, employee_id, attendance_id, latitude, longitude, accuracy, address, captured_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [orgId, admin.id, admin.employee_id, rows[0].id, 13.0502 + p * 0.0011, 80.2062 + p * 0.0008, 6 + p, 'Villas at ECR, Pallikaranai, Chennai', ts(date, 9, 20 + p * 50)],
      );
    }
  }
}

// A pending + approved leave for the admin so My Application History is populated.
await db.query('delete from leaves where employee_id = $1 and reason like $2', [admin.id, '[ui-audit]%']);
await db.query(
  `insert into leaves (organization_id, employee_id, employee_name, applied_date, start_date, end_date, total_days, type, reason, status)
   values ($1,$2,$3,current_date,current_date + 9,current_date + 10,2,'ANNUAL',$4,'PENDING_HR')`,
  [orgId, admin.id, admin.name, '[ui-audit] Family trip to Pondicherry.'],
);
await db.query(
  `insert into leaves (organization_id, employee_id, employee_name, applied_date, start_date, end_date, total_days, type, reason, status, manager_remarks, approver_remarks, decided_by_name, decided_at)
   values ($1,$2,$3,current_date - 30,current_date - 25,current_date - 25,1,'SICK',$4,'APPROVED','Medical certificate produced.','Verified by HR.','Grace Wood Admin', now() - interval '24 days')`,
  [orgId, admin.id, admin.name, '[ui-audit] Viral fever.'],
);

// Review cycle + reviews.
await db.query("delete from performance_reviews where employee_id in (select id::text from profiles where email like '%@gw.demo')");
await db.query("delete from review_cycles where name like '2026 Annual Performance Review%'");
const { rows: cycles } = await db.query(
  `insert into review_cycles (organization_id, name, cycle_type, start_date, end_date, review_start_date, review_end_date, is_active, status)
   values ($1,'2026 Annual Performance Review','YEAR_END', current_date - 300, current_date + 20, current_date - 25, current_date + 20, true, 'OPEN') returning id`,
  [orgId],
);
const cycleId = cycles[0].id;
const comps = ['AGILITY', 'COLLABORATION', 'CRAFTSMANSHIP', 'CUSTOMER_FOCUS', 'INNOVATION', 'DEVELOPING_OTHERS'];
const ratings = (seed) => comps.map((competencyId, i) => ({ competencyId, rating: ((seed + i) % 5) + 1, comment: i === 2 ? 'Consistently excellent finish quality on every project.' : '' }));
const statuses = [
  { status: 'DRAFT', self: false, mgr: false },
  { status: 'DRAFT', self: false, mgr: false },
  { status: 'SELF_REVIEW_SUBMITTED', self: true, mgr: false },
  { status: 'SELF_REVIEW_SUBMITTED', self: true, mgr: false },
  { status: 'MANAGER_REVIEWED', self: true, mgr: true },
  { status: 'MANAGER_REVIEWED', self: true, mgr: true },
  { status: 'COMPLETED', self: true, mgr: true },
];
for (let i = 0; i < statuses.length; i++) {
  const e = emps[i];
  const st = statuses[i];
  await db.query(
    `insert into performance_reviews (organization_id, cycle_id, employee_id, employee_name, line_manager_id, manager_name, status,
        submitted_at, manager_reviewed_at, completed_at, finalized_by, self_ratings, manager_ratings, hr_overall_rating, hr_final_remarks,
        present_days, absent_days, late_days, early_out_days, attendance_percentage, annual_leave_taken, casual_leave_taken, sick_leave_taken)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
    [orgId, cycleId, e.id, e.name, admin.id, admin.name, st.status,
     st.self ? new Date(Date.now() - 86400000 * 3).toISOString() : null,
     st.mgr ? new Date(Date.now() - 86400000 * 2).toISOString() : null,
     st.status === 'COMPLETED' ? new Date(Date.now() - 86400000).toISOString() : null,
     st.status === 'COMPLETED' ? 'Grace Wood Admin' : null,
     JSON.stringify(st.self ? ratings(i) : []),
     JSON.stringify(st.mgr ? ratings(i + 2) : []),
     st.status === 'COMPLETED' ? 'EXCELLENT' : null,
     st.status === 'COMPLETED' ? 'Outstanding year — consistently raised the bar for the whole team.' : null,
     22, 1, 2, 1, 91.6, 4, 2, 1],
  );
}

console.log('extra seed:', { adminAtt, cycleId, reviews: statuses.length });
await db.end();
