-- ============================================================
-- Grace Wood Industry HR — consolidated schema
-- Derived from the upstream OpenHRApp Supabase migrations
-- (0001..0055), reduced to a single-company, plain-Postgres
-- deployment: no RLS (the API enforces access), no auth.users
-- (profiles carry credentials directly), no platform tables.
-- ============================================================

create extension if not exists "pgcrypto";

-- Automatic updated_at stamping
create or replace function touch_updated() returns trigger as $$
begin
  new.updated = now();
  return new;
end;
$$ language plpgsql;

-- ============================================================
-- ORGANIZATIONS (single seeded row for Grace Wood Industry)
-- ============================================================
create table if not exists organizations (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  country     text not null default 'BD',
  address     text,
  logo        text,
  timezone    text not null default 'UTC',
  created     timestamptz not null default now(),
  updated     timestamptz not null default now()
);
drop trigger if exists trg_organizations_updated on organizations;
create trigger trg_organizations_updated before update on organizations
  for each row execute function touch_updated();

-- ============================================================
-- PROFILES (users; credentials live here, no auth.users)
-- ============================================================
create table if not exists profiles (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid references organizations(id) on delete cascade,
  email           text unique,
  password_hash   text not null default '',
  name            text,
  role            text not null default 'EMPLOYEE'
                  check (role in ('ADMIN','HR','MANAGER','EMPLOYEE','TEAM_LEAD','MANAGEMENT')),
  status          text not null default 'ACTIVE'
                  check (status in ('ACTIVE','INACTIVE','ON_LEAVE')),
  verified        boolean default false,
  employee_id     text,
  designation     text,
  department      text,
  line_manager_id uuid references profiles(id) on delete set null,
  team_id         uuid,
  shift_id        uuid,
  avatar          text,
  employment_type text,
  work_type       text,
  joining_date    date,
  salary          numeric,
  mobile          text,
  emergency_contact text,
  location        text,
  created         timestamptz not null default now(),
  updated         timestamptz not null default now()
);
create index if not exists idx_profiles_organization_id on profiles(organization_id);
create index if not exists idx_profiles_role on profiles(role);
create index if not exists idx_profiles_employee_id on profiles(organization_id, employee_id);
create index if not exists idx_profiles_status on profiles(organization_id, status);
create index if not exists idx_profiles_line_manager on profiles(line_manager_id);
create index if not exists idx_profiles_team on profiles(team_id);

-- ============================================================
-- TEAMS
-- ============================================================
create table if not exists teams (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name            text not null,
  department      text,
  leader_id       uuid references profiles(id) on delete set null,
  created         timestamptz not null default now(),
  updated         timestamptz not null default now()
);
create index if not exists idx_teams_organization_id on teams(organization_id);
alter table profiles
  drop constraint if exists fk_profiles_team_id;
alter table profiles
  add constraint fk_profiles_team_id foreign key (team_id) references teams(id) on delete set null;
drop trigger if exists trg_teams_updated on teams;
create trigger trg_teams_updated before update on teams
  for each row execute function touch_updated();

-- ============================================================
-- SHIFTS
-- ============================================================
create table if not exists shifts (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null references organizations(id) on delete cascade,
  name                  text not null,
  start_time            time not null,
  end_time              time not null,
  late_grace_period     integer default 0,
  early_out_grace_period integer default 0,
  earliest_check_in     time,
  auto_session_close_time time,
  working_days          text[] default array['MON','TUE','WED','THU','FRI'],
  is_default            boolean default false,
  created               timestamptz not null default now(),
  updated               timestamptz not null default now()
);
create index if not exists idx_shifts_organization_id on shifts(organization_id);
alter table profiles
  drop constraint if exists fk_profiles_shift_id;
alter table profiles
  add constraint fk_profiles_shift_id foreign key (shift_id) references shifts(id) on delete set null;
drop trigger if exists trg_shifts_updated on shifts;
create trigger trg_shifts_updated before update on shifts
  for each row execute function touch_updated();

-- ============================================================
-- ATTENDANCE
-- ============================================================
create table if not exists attendance (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  profile_id      uuid references profiles(id) on delete cascade,
  employee_id     text not null,
  employee_name   text,
  date            date not null,
  check_in        timestamptz,
  check_out       timestamptz,
  status          text default 'PRESENT'
                  check (status in ('PRESENT','ABSENT','LATE','HALF_DAY','HOLIDAY','LEAVE','REMOTE','EARLY_OUT')),
  duty_type       text,
  location        text,
  latitude        double precision,
  longitude       double precision,
  selfie          text,
  remarks         text,
  reconcile       boolean default false,
  created         timestamptz not null default now(),
  updated         timestamptz not null default now()
);
create index if not exists idx_attendance_organization_id on attendance(organization_id);
create index if not exists idx_attendance_employee_date on attendance(organization_id, employee_id, date);
create index if not exists idx_attendance_date on attendance(organization_id, date);
create index if not exists idx_attendance_profile_id on attendance(profile_id);
create index if not exists idx_attendance_open_sessions on attendance(profile_id, check_out)
  where check_out is null;
-- Backstop for the API replay guard: the same punch (person, day, check-in
-- time) can only exist once, even if a request slips past the pre-check.
create unique index if not exists uq_attendance_unique_punch
  on attendance (organization_id, profile_id, date, check_in)
  where check_in is not null;
-- Backstop for the API open-session guard: at most ONE open check-in session
-- (check_in IS NOT NULL AND check_out IS NULL) per employee per workday. A stale
-- tab used to create a second row with check_out NULL because two different
-- check-in minutes both looked new. Rows with no check_in (manual ABSENT/LEAVE
-- entries) are not sessions and are excluded. The API rejects the second
-- check-in with 409; this index is the DB backstop. The migration is
-- idempotent: an older index built with the broader "check_out IS NULL"
-- predicate is dropped/recreated, and existing data with legacy duplicate open
-- sessions skips creation with a notice instead of failing boot (the API guard
-- still holds).
do $$
declare
  idxdef text;
begin
  select indexdef into idxdef
    from pg_indexes
   where schemaname = current_schema() and indexname = 'uq_attendance_open_session';
  if idxdef is not null and idxdef not like '%check_in IS NOT NULL%' then
    execute 'drop index uq_attendance_open_session';
  end if;
  begin
    create unique index if not exists uq_attendance_open_session
      on attendance (organization_id, profile_id, date)
      where check_in is not null and check_out is null;
  exception when unique_violation then
    raise notice 'uq_attendance_open_session not created: duplicate open sessions exist';
  end;
end $$;
drop trigger if exists trg_attendance_updated on attendance;
create trigger trg_attendance_updated before update on attendance
  for each row execute function touch_updated();

-- ============================================================
-- LEAVES
-- ============================================================
create table if not exists leaves (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  employee_id     text not null,
  employee_name   text,
  line_manager_id text,
  applied_date    date,
  start_date      date not null,
  end_date        date not null,
  total_days      numeric default 1,
  type            text not null,
  reason          text,
  status          text not null default 'PENDING_MANAGER'
                  check (status in ('PENDING_MANAGER','PENDING_HR','APPROVED','REJECTED','CANCELLED')),
  manager_remarks text,
  approver_remarks text,
  decided_by      text,
  decided_by_name text,
  decided_at      timestamptz,
  created         timestamptz not null default now(),
  updated         timestamptz not null default now()
);
create index if not exists idx_leaves_organization_id on leaves(organization_id);
create index if not exists idx_leaves_employee_id on leaves(organization_id, employee_id);
create index if not exists idx_leaves_status on leaves(organization_id, status);
create index if not exists idx_leaves_start_date on leaves(organization_id, start_date);
drop trigger if exists trg_leaves_updated on leaves;
create trigger trg_leaves_updated before update on leaves
  for each row execute function touch_updated();

-- ============================================================
-- ANNOUNCEMENTS
-- ============================================================
create table if not exists announcements (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  author_id       uuid references profiles(id) on delete set null,
  author_name     text,
  title           text not null,
  content         text,
  items           jsonb,
  priority        text default 'NORMAL'
                  check (priority in ('LOW','NORMAL','HIGH','URGENT')),
  target_roles    text[],
  expires_at      timestamptz,
  response        text,
  created         timestamptz not null default now(),
  updated         timestamptz not null default now()
);
create index if not exists idx_announcements_organization_id on announcements(organization_id);
drop trigger if exists trg_announcements_updated on announcements;
create trigger trg_announcements_updated before update on announcements
  for each row execute function touch_updated();

-- ============================================================
-- NOTIFICATIONS
-- ============================================================
create table if not exists notifications (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid references organizations(id) on delete cascade,
  user_id         uuid references profiles(id) on delete cascade,
  type            text not null,
  title           text not null,
  message         text,
  is_read         boolean default false,
  priority        text default 'NORMAL'
                  check (priority in ('LOW','NORMAL','HIGH','URGENT')),
  reference_id    text,
  reference_type  text,
  action_url      text,
  metadata        jsonb,
  items           jsonb,
  created         timestamptz not null default now(),
  updated         timestamptz not null default now()
);
create index if not exists idx_notifications_user_id on notifications(user_id, is_read);
create index if not exists idx_notifications_organization_id on notifications(organization_id);
drop trigger if exists trg_notifications_updated on notifications;
create trigger trg_notifications_updated before update on notifications
  for each row execute function touch_updated();

-- ============================================================
-- SETTINGS (key-value per org; values are JSON strings)
-- ============================================================
create table if not exists settings (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  key             text not null,
  value           text,
  created         timestamptz not null default now(),
  updated         timestamptz not null default now(),
  unique (organization_id, key)
);
create index if not exists idx_settings_organization_key on settings(organization_id, key);
drop trigger if exists trg_settings_updated on settings;
create trigger trg_settings_updated before update on settings
  for each row execute function touch_updated();

-- ============================================================
-- REVIEW CYCLES
-- ============================================================
create table if not exists review_cycles (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  name              text not null,
  cycle_type        text,
  start_date        date,
  end_date          date,
  review_start_date date,
  review_end_date   date,
  is_active         boolean default true,
  status            text,
  created           timestamptz not null default now(),
  updated           timestamptz not null default now()
);
create index if not exists idx_review_cycles_organization_id on review_cycles(organization_id);
drop trigger if exists trg_review_cycles_updated on review_cycles;
create trigger trg_review_cycles_updated before update on review_cycles
  for each row execute function touch_updated();

-- ============================================================
-- PERFORMANCE REVIEWS
-- ============================================================
create table if not exists performance_reviews (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references organizations(id) on delete cascade,
  cycle_id            uuid references review_cycles(id) on delete set null,
  employee_id         text not null,
  employee_name       text,
  line_manager_id     text,
  manager_name        text,
  status              text default 'PENDING',
  submitted_at        timestamptz,
  completed_at        timestamptz,
  finalized_by        text,
  self_ratings        jsonb,
  manager_ratings     jsonb,
  manager_reviewed_at timestamptz,
  hr_overall_rating   text,
  hr_final_remarks    text,
  rating              text,
  competency          jsonb,
  active_competencies jsonb,
  comment             text,
  present_days        integer,
  absent_days         integer,
  late_days           integer,
  early_out_days      integer,
  attendance_percentage numeric,
  annual_leave_taken  integer,
  casual_leave_taken  integer,
  sick_leave_taken    integer,
  leave_summary_json  jsonb,
  created             timestamptz not null default now(),
  updated             timestamptz not null default now()
);
create index if not exists idx_perf_reviews_organization_id on performance_reviews(organization_id);
create index if not exists idx_perf_reviews_cycle_id on performance_reviews(cycle_id);
create index if not exists idx_perf_reviews_employee_id on performance_reviews(organization_id, employee_id);
drop trigger if exists trg_perf_reviews_updated on performance_reviews;
create trigger trg_perf_reviews_updated before update on performance_reviews
  for each row execute function touch_updated();

-- ============================================================
-- AUDIT LOGS
-- ============================================================
create table if not exists audit_logs (
  id              uuid primary key default gen_random_uuid(),
  occurred_at     timestamptz not null default now(),
  actor_id        uuid,
  actor_role      text,
  actor_org_id    uuid,
  organization_id uuid,
  table_name      text not null,
  record_id       text not null,
  action          text not null check (action in ('INSERT','UPDATE','DELETE')),
  changed_fields  text[],
  old_data        jsonb,
  new_data        jsonb
);
create index if not exists audit_logs_org_time_idx on audit_logs (organization_id, occurred_at desc);
create index if not exists audit_logs_record_idx on audit_logs (table_name, record_id, occurred_at desc);
create index if not exists audit_logs_actor_idx on audit_logs (actor_id, occurred_at desc);

-- ============================================================
-- LOCATION PINGS (duty-period trail, 15-minute cadence)
-- ============================================================
create table if not exists location_pings (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  profile_id      uuid references profiles(id) on delete cascade,
  employee_id     text not null,
  attendance_id   uuid references attendance(id) on delete cascade,
  latitude        double precision not null,
  longitude       double precision not null,
  accuracy        double precision,
  address         text,
  captured_at     timestamptz not null default now(),
  created         timestamptz not null default now()
);
create index if not exists idx_pings_org_emp_time on location_pings(organization_id, employee_id, captured_at desc);
create index if not exists idx_pings_attendance on location_pings(attendance_id);

-- ============================================================
-- REVOKED TOKENS (JWT jti deny-list; rows expire with the token)
-- ============================================================
-- Access/refresh tokens carry a random jti. Logout and refresh-token
-- rotation insert the presented token's jti here; requireAuth and
-- /auth/refresh reject any token whose jti is present and unexpired.
-- The API keeps a bounded in-memory cache of the same ids; this table is
-- the durable, cross-instance source of truth. Expired rows are pruned at
-- boot and hourly (cleanupRevokedTokens).
create table if not exists revoked_tokens (
  jti         text primary key,
  token_type  text not null default 'access',
  user_id     uuid,
  expires_at  timestamptz not null,
  created     timestamptz not null default now()
);
create index if not exists idx_revoked_tokens_expires on revoked_tokens(expires_at);
