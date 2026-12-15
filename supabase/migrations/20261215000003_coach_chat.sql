-- Coach chat: conversation history + a READ-ONLY database role Claude's
-- queries run as. The role can SELECT the fitness data tables only; it cannot
-- see auth_pin, sessions, push_subscriptions or ai_usage, and cannot write.

create table chat_messages (
  id          bigserial primary key,
  created_at  timestamptz not null default now(),
  role        text not null check (role in ('user', 'assistant')),
  content     text not null,
  meta        jsonb            -- e.g. {"queries": 2, "summary": "Checked 6 workouts"}
);
alter table chat_messages enable row level security;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'coach_reader') then
    create role coach_reader nologin noinherit;
  end if;
end $$;

-- Let the Edge Function's connection role switch to coach_reader with SET ROLE.
grant coach_reader to current_user;

grant usage on schema public to coach_reader;
do $$
declare t text;
begin
  foreach t in array array['profile','plan_versions','daily_plans','checkins','workouts','body_weights','meals','settings','chat_messages']
  loop
    execute format('grant select on table %I to coach_reader', t);
    execute format('create policy coach_read on %I for select to coach_reader using (true)', t);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table chat_messages from anon, authenticated;
    revoke all on all sequences in schema public from anon, authenticated;
  end if;
end $$;
