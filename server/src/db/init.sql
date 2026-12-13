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
-- Guarded: legacy data (offline replays before the API guard existed) can already
-- contain duplicates, and a bare CREATE UNIQUE INDEX would abort initSchema and
-- crash-loop the app on every boot.
do $$
begin
  begin
    create unique index if not exists uq_attendance_unique_punch
      on attendance (organization_id, profile_id, date, check_in)
      where check_in is not null;
  exception when unique_violation then
    raise notice 'uq_attendance_unique_punch not created: duplicate punch rows exist';
  end;
end $$;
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
-- ── Dual-camera proof ──────────────────────────────────────────────────────
-- The check-in pair is (selfie, context_photo); the check-out pair is
-- (checkout_selfie, checkout_context_photo). capture_mode / capture_skew_ms /
-- capture_meta describe how and when the pair was obtained (simultaneous,
-- sequential, single camera, or manual picker) and are written by
-- /api/uploads/photo together with the image. Idempotent for existing DBs.
alter table attendance add column if not exists context_photo text;
alter table attendance add column if not exists capture_mode text;
alter table attendance add column if not exists capture_skew_ms integer;
alter table attendance add column if not exists capture_meta jsonb;
alter table attendance add column if not exists checkout_selfie text;
alter table attendance add column if not exists checkout_context_photo text;
alter table attendance add column if not exists checkout_capture_mode text;
alter table attendance add column if not exists checkout_capture_skew_ms integer;
alter table attendance add column if not exists checkout_capture_meta jsonb;

-- ── Overtime approval ─────────────────────────────────────────────────────
-- The overtime MINUTES are derived at read time (server/src/overtime.ts) from
-- the punch pair + shift length + policy. Only the human decision is stored:
--   PENDING  — calculated, waiting for an ADMIN/HR decision
--   APPROVED — approved (overtime_approved_minutes freezes the payable amount)
--   REJECTED — declined
-- Corrections to date/check-in/check-out reset the decision to PENDING.
alter table attendance add column if not exists overtime_status text not null default 'PENDING'
  check (overtime_status in ('PENDING','APPROVED','REJECTED'));
alter table attendance add column if not exists overtime_approved_minutes integer;
alter table attendance add column if not exists overtime_decided_by uuid references profiles(id) on delete set null;
alter table attendance add column if not exists overtime_decided_at timestamptz;
alter table attendance add column if not exists overtime_note text;
create index if not exists idx_attendance_overtime_pending
  on attendance (organization_id, overtime_status)
  where overtime_status = 'PENDING';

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
-- Upgrade columns (idempotent): read receipts + event dedupe keys.
alter table notifications add column if not exists read_at timestamptz;
alter table notifications add column if not exists dedupe_key text;
create index if not exists idx_notifications_user_id on notifications(user_id, is_read);
create index if not exists idx_notifications_organization_id on notifications(organization_id);
-- Stable ordering/cursor pagination and inbox filtering.
create index if not exists idx_notifications_user_created on notifications(user_id, created desc, id desc);
create index if not exists idx_notifications_org_created on notifications(organization_id, created desc, id desc);
create index if not exists idx_notifications_user_type_created on notifications(user_id, type, created desc);
-- Dedupe: automatic event notifications carry an event key; the same event can
-- never be inserted twice for the same user (retries, cron overlaps, replayed
-- webhooks). Admin sends carry no key and are always inserted.
-- Guarded for the same reason: pre-dedupe rows may already collide.
do $$
begin
  begin
    create unique index if not exists uq_notifications_org_user_dedupe
      on notifications(organization_id, user_id, dedupe_key)
      where dedupe_key is not null;
  exception when unique_violation then
    raise notice 'uq_notifications_org_user_dedupe not created: duplicate dedupe_key rows exist';
  end;
end $$;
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

-- ============================================================
-- AUDIT TRAIL v2 — semantic event columns + per-table audit mirrors
-- ============================================================
-- Two complementary layers:
--   1. audit_logs (defined above) — CENTRAL, semantic events only (logins,
--      logouts, password changes/resets, exports, access denials). It also
--      keeps the historical row-change rows written before this migration.
--   2. <table>_audit — one row-level history table per business table,
--      populated by the generic audit_row_change() trigger. Every insert,
--      update and delete of a business row is mirrored with old/new values,
--      the changed field list, and actor/request attribution.
--
-- Everything below is idempotent: initSchema() re-runs this file on every
-- boot against databases that already hold production data. The action
-- constraint is only rebuilt when its definition is the old 3-action one.
-- ============================================================

alter table audit_logs add column if not exists request_id text;
alter table audit_logs add column if not exists ip text;
alter table audit_logs add column if not exists user_agent text;
alter table audit_logs add column if not exists actor_email text;

do $$
declare
  existing_def text;
begin
  select pg_get_constraintdef(c.oid) into existing_def
    from pg_constraint c
   where c.conrelid = 'audit_logs'::regclass
     and c.conname = 'audit_logs_action_check';
  if existing_def is null then
    alter table audit_logs add constraint audit_logs_action_check check (action in (
      'INSERT', 'UPDATE', 'DELETE',
      'LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGIN_LOCKED', 'LOGOUT',
      'PASSWORD_CHANGE', 'PASSWORD_RESET', 'EXPORT', 'ACCESS_DENIED'
    ));
  elsif existing_def not like '%LOGIN_SUCCESS%' then
    alter table audit_logs drop constraint audit_logs_action_check;
    alter table audit_logs add constraint audit_logs_action_check check (action in (
      'INSERT', 'UPDATE', 'DELETE',
      'LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGIN_LOCKED', 'LOGOUT',
      'PASSWORD_CHANGE', 'PASSWORD_RESET', 'EXPORT', 'ACCESS_DENIED'
    ));
  end if;
end $$;

-- ------------------------------------------------------------
-- Payload safety
-- ------------------------------------------------------------
-- Audit rows must never balloon or contain credentials:
--   * password/secret/token-ish columns are stored as [redacted]
--   * any single text value over 2000 chars is truncated (selfie base64,
--     long remarks, data: URLs)
--   * a row whose JSON still exceeds 64 KB is replaced by a summary object
-- The trigger still records the change itself in every case.
create or replace function audit_sanitize_payload(payload jsonb) returns jsonb as $fn$
declare
  cleaned jsonb := '{}'::jsonb;
  key_name text;
  value jsonb;
  text_value text;
begin
  if payload is null or jsonb_typeof(payload) <> 'object' then
    return payload;
  end if;
  for key_name in select jsonb_object_keys(payload) loop
    value := payload -> key_name;
    if key_name ~* '(password|passwd|secret|token|authorization|credential|api[_-]?key)' then
      cleaned := cleaned || jsonb_build_object(key_name, '[redacted]');
    elsif jsonb_typeof(value) = 'string' then
      text_value := value #>> '{}';
      if length(text_value) > 2000 then
        cleaned := cleaned || jsonb_build_object(
          key_name, left(text_value, 2000) || '...[truncated]'
        );
      else
        cleaned := cleaned || jsonb_build_object(key_name, value);
      end if;
    else
      cleaned := cleaned || jsonb_build_object(key_name, value);
    end if;
  end loop;
  if octet_length(cleaned::text) > 65536 then
    return jsonb_build_object(
      '_truncated', true,
      '_reason', 'payload_exceeds_64kb',
      '_original_bytes', octet_length(payload::text)
    );
  end if;
  return cleaned;
end;
$fn$ language plpgsql immutable;

-- ------------------------------------------------------------
-- Generic row-change trigger
-- ------------------------------------------------------------
-- Reads the actor from the request-scoped PostgreSQL settings applied by
-- server/src/db.ts (set_config(..., true) on the same session/transaction that
-- runs the statement):
--   app.actor_id, app.actor_email, app.actor_role,
--   app.organization_id, app.request_id, app.ip, app.user_agent
-- Cron/seed/system writes run without a context and are stored with a NULL
-- actor (rendered as "System" in the UI).
--
-- There is deliberately NO trigger on any *_audit table and none on
-- audit_logs, so the trigger can never recurse.
create or replace function audit_row_change() returns trigger as $fn$
declare
  old_raw jsonb;
  new_raw jsonb;
  old_row jsonb;
  new_row jsonb;
  changed text[];
  actor uuid;
  actor_email text;
  actor_role text;
  request_id text;
  client_ip text;
  org uuid;
  rec text;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    old_raw := to_jsonb(old);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    new_raw := to_jsonb(new);
  end if;

  if tg_op = 'UPDATE' then
    -- Real field changes only: the BEFORE UPDATE touch_updated() trigger always
    -- rewrites updated, which would otherwise pollute every changed_fields list.
    select coalesce(array_agg(key order by key), '{}'::text[])
      into changed
      from (
        select key
          from jsonb_each(new_raw) n
         where key not in ('created', 'updated')
           and (not (old_raw ? key) or (old_raw -> key) is distinct from n.value)
        union
        select key
          from jsonb_each(old_raw) o
         where key not in ('created', 'updated')
           and not (new_raw ? key)
      ) diff;
  end if;

  old_row := audit_sanitize_payload(old_raw);
  new_row := audit_sanitize_payload(new_raw);

  if tg_op = 'DELETE' then
    rec := old.id::text;
    if tg_table_name = 'organizations' then
      org := old.id;
    else
      org := old.organization_id;
    end if;
  else
    rec := new.id::text;
    if tg_table_name = 'organizations' then
      org := new.id;
    else
      org := new.organization_id;
    end if;
  end if;

  begin
    actor := nullif(btrim(current_setting('app.actor_id', true)), '')::uuid;
  exception when others then
    actor := null;
  end;
  actor_email := nullif(btrim(current_setting('app.actor_email', true)), '');
  actor_role := nullif(btrim(current_setting('app.actor_role', true)), '');
  request_id := nullif(btrim(current_setting('app.request_id', true)), '');
  client_ip := nullif(btrim(current_setting('app.ip', true)), '');

  execute format(
    'insert into %I (operation, record_id, old_data, new_data, changed_fields,
                     actor_id, actor_email, actor_role, organization_id,
                     request_id, ip)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)',
    tg_table_name || '_audit'
  ) using tg_op, rec, old_row, new_row, changed,
          actor, actor_email, actor_role, org, request_id, client_ip;

  -- AFTER trigger: the return value is ignored.
  return null;
end;
$fn$ language plpgsql;

-- ------------------------------------------------------------
-- Per-table audit tables + triggers
-- ------------------------------------------------------------
-- One mirror per business table. Only the tables listed here get a trigger;
-- tables added later must be added to BOTH this array and
-- server/src/auditTables.ts.
do $audit$
declare
  audited text[] := array[
    'profiles', 'organizations', 'attendance', 'leaves', 'announcements',
    'notifications', 'teams', 'shifts', 'settings', 'review_cycles',
    'performance_reviews', 'location_pings'
  ];
  t text;
  audit_table text;
begin
  foreach t in array audited loop
    audit_table := t || '_audit';

    execute format($ddl$
      create table if not exists %I (
        id              uuid primary key default gen_random_uuid(),
        occurred_at     timestamptz not null default now(),
        operation       text not null,
        record_id       text not null,
        old_data        jsonb,
        new_data        jsonb,
        changed_fields  text[],
        actor_id        uuid,
        actor_email     text,
        actor_role      text,
        organization_id uuid,
        request_id      text,
        ip              text
      )
    $ddl$, audit_table);

    execute format('create index if not exists %I on %I (occurred_at desc)',
                   audit_table || '_occurred_idx', audit_table);
    execute format('create index if not exists %I on %I (record_id)',
                   audit_table || '_record_idx', audit_table);
    execute format('create index if not exists %I on %I (actor_id)',
                   audit_table || '_actor_idx', audit_table);
    execute format('create index if not exists %I on %I (organization_id, occurred_at desc)',
                   audit_table || '_org_time_idx', audit_table);

    execute format('drop trigger if exists %I on %I',
                   'trg_' || t || '_audit', t);
    execute format(
      'create trigger %I after insert or update or delete on %I
         for each row execute function audit_row_change()',
      'trg_' || t || '_audit', t);
  end loop;
end
$audit$;


-- ============================================================
-- GEOCODE CACHE + ADDRESS PROVENANCE
-- ============================================================
-- Reverse-geocoded labels are cached per accuracy-sized grid cell so a
-- stationary phone reuses one name instead of flapping between landmarks, and
-- so the free providers are only asked once per place.
create table if not exists geocode_cache (
  cell_key        text primary key,
  latitude        double precision not null,
  longitude       double precision not null,
  accuracy_bucket integer not null default 30,
  label           text,
  provider        text not null default 'none',
  score           integer not null default 0,
  match_distance_m double precision,
  resolved_at     timestamptz not null default now(),
  expires_at      timestamptz not null
);
create index if not exists idx_geocode_cache_expires on geocode_cache(expires_at);

-- Which provider produced a stored label and how specific it is. Lets the app
-- show attribution, lets the backfill upgrade vague legacy labels, and makes a
-- bad label explainable instead of anonymous.
alter table location_pings add column if not exists address_provider text;
alter table location_pings add column if not exists address_score integer;
alter table location_pings add column if not exists address_resolved_at timestamptz;
create index if not exists idx_pings_address_pending
  on location_pings (organization_id, captured_at desc)
  where address is null or address_score is null or address_score < 8;
