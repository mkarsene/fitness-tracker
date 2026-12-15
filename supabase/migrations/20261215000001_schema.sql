-- Fitness tracker schema (single user).
-- Every table has RLS enabled and NO policies: the public anon/authenticated
-- roles can read or write nothing. Only the Edge Functions (direct Postgres
-- connection as the service role) touch data.

create extension if not exists pgcrypto;

-- ---------- Auth ----------
create table auth_pin (
  id            int primary key default 1 check (id = 1),
  pin_hash      text,                 -- hex PBKDF2-SHA256, null until setup
  salt          text,                 -- base64
  iterations    int,
  failed_count  int not null default 0,
  lockouts      int not null default 0,
  locked_until  timestamptz,
  updated_at    timestamptz not null default now()
);
insert into auth_pin (id) values (1);

create table sessions (
  token_hash  text primary key,       -- sha256 hex of the bearer token
  created_at  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  expires_at  timestamptz not null,
  user_agent  text
);
create index sessions_expires_idx on sessions (expires_at);

-- ---------- Profile & plan ----------
create table profile (
  id          int primary key default 1 check (id = 1),
  answers     jsonb not null,         -- onboarding questionnaire
  timezone    text not null default 'UTC',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table plan_versions (
  id             bigserial primary key,
  created_at     timestamptz not null default now(),
  status         text not null check (status in ('proposed','active','archived','rejected')),
  source         text not null check (source in ('onboarding','revision','checkin','replan')),
  plan           jsonb not null,      -- validated Plan JSON from Claude
  change_summary text not null default '',
  baseline       jsonb,               -- {ladder_id: step_index} at activation
  activated_at   timestamptz
);
create unique index plan_one_active on plan_versions ((status)) where status = 'active';

create table daily_plans (
  date          date primary key,     -- user's local date
  plan          jsonb not null,       -- validated DailyPlan JSON
  generated_by  text not null check (generated_by in ('claude','fallback')),
  plan_version  bigint references plan_versions(id),
  created_at    timestamptz not null default now()
);

create table checkins (
  id               bigserial primary key,
  created_at       timestamptz not null default now(),
  kind             text not null check (kind in ('weekly','manual','auto')),
  note             text,
  plan_version_id  bigint references plan_versions(id)
);

-- ---------- Logs (client-generated UUIDs so offline writes sync idempotently) ----------
create table workouts (
  id           uuid primary key,
  date         date not null,
  mode         text not null check (mode in ('home','travel')),
  skipped      boolean not null default false,
  effort       int check (effort between 1 and 10),
  duration_min int,
  notes        text,
  entries      jsonb not null default '[]'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  deleted      boolean not null default false
);
create index workouts_date_idx on workouts (date);

create table body_weights (
  id          uuid primary key,
  date        date not null,
  kg          numeric(5,2) not null check (kg between 25 and 400),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted     boolean not null default false
);
create index body_weights_date_idx on body_weights (date);

create table meals (
  id           uuid primary key,
  date         date not null,
  meal_type    text not null check (meal_type in ('breakfast','lunch','dinner','snack')),
  description  text not null,
  kcal         int,
  protein_g    int,
  advice       jsonb,                 -- Claude's answer, if the meal came from advice
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  deleted      boolean not null default false
);
create index meals_date_idx on meals (date);

-- ---------- Reminders & push ----------
create table push_subscriptions (
  endpoint    text primary key,
  p256dh      text not null,
  auth        text not null,
  created_at  timestamptz not null default now()
);

create table settings (
  id          int primary key default 1 check (id = 1),
  reminders   jsonb not null default '{
    "enabled": true,
    "workout": "07:00",
    "meals": ["12:30", "19:30"],
    "weigh_in": {"weekday": 1, "time": "07:00"},
    "review_time": "04:00",
    "checkin_weekday": 0
  }'::jsonb,
  sent        jsonb not null default '{}'::jsonb,  -- {reminder_key: 'YYYY-MM-DD'}
  updated_at  timestamptz not null default now()
);
insert into settings (id) values (1);

-- Simple per-day counter to cap Claude spend.
create table ai_usage (
  day    date not null,
  kind   text not null,
  count  int not null default 0,
  primary key (day, kind)
);

-- ---------- Lock everything down ----------
do $$
declare t text;
begin
  foreach t in array array['auth_pin','sessions','profile','plan_versions','daily_plans','checkins',
                           'workouts','body_weights','meals','push_subscriptions','settings','ai_usage']
  loop
    execute format('alter table %I enable row level security', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on table %I from anon', t);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on table %I from authenticated', t);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on all sequences in schema public from anon, authenticated;
    revoke all on all functions in schema public from anon, authenticated;
  end if;
end $$;
