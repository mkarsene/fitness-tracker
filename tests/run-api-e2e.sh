#!/usr/bin/env bash
# Runs the API end-to-end tests locally: fresh Postgres DB + mock Claude + the api Edge Function under Deno.
# Needs: a local Postgres on $PGPORT (roles anon/authenticated), deno, node.
set -euo pipefail
PGPORT=${PGPORT:-54329}; DB=${DB:-fitness}; WORK=${WORK:-$(mktemp -d)}
Q="psql -q -h 127.0.0.1 -p $PGPORT -U postgres"
$Q -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; create role authenticated nologin; end if; end \$\$;"
$Q -c "drop database if exists $DB with (force)" -c "create database $DB"
$Q -d $DB -c "alter default privileges in schema public grant all on tables to anon, authenticated; grant usage on schema public to anon, authenticated;"
# Stand-in for Supabase Vault (not encrypted; tests only).
$Q -d $DB <<'SQL'
create schema vault;
create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, secret text);
create view vault.decrypted_secrets as select id, name, secret as decrypted_secret from vault.secrets;
create function vault.create_secret(new_secret text, new_name text default null) returns uuid language sql as $$ insert into vault.secrets(name, secret) values (new_name, new_secret) returning id $$;
create function vault.update_secret(secret_id uuid, new_secret text default null) returns void language sql as $$ update vault.secrets set secret = new_secret where id = secret_id $$;
SQL
for f in supabase/migrations/*_schema.sql supabase/migrations/*_coach_chat.sql supabase/migrations/*_routine.sql; do $Q -d $DB -v ON_ERROR_STOP=1 -f "$f" >/dev/null; done
node scripts/generate-secrets.mjs | grep = > "$WORK/secrets.env"; set -a; . "$WORK/secrets.env"; set +a
MOCK_LOG="$WORK/mock.jsonl" node tests/mock-anthropic.mjs > "$WORK/mock.log" 2>&1 & MOCK=$!
( cd supabase/functions && SUPABASE_DB_URL="postgres://postgres@127.0.0.1:$PGPORT/$DB" ANTHROPIC_API_KEY=sk-test-mock \
  OPENAI_BASE_URL=http://127.0.0.1:54400/openai GEMINI_BASE_URL=http://127.0.0.1:54400/gemini \
  ANTHROPIC_BASE_URL=http://127.0.0.1:54400 ALLOWED_ORIGINS=http://localhost:4173 VAPID_SUBJECT=mailto:test@example.com \
  deno run -A --config deno.json api/index.ts > "$WORK/api.log" 2>&1 ) & API_PID=$!
trap 'kill $MOCK $API_PID 2>/dev/null; pkill -f "deno run -A --config deno.json api/index.ts" || true' EXIT
for i in $(seq 1 30); do curl -sf localhost:8000/api/auth/status >/dev/null && break; sleep 1; done
SQL_CMD="$Q -v ON_ERROR_STOP=1 -d $DB" API=http://localhost:8000/api MOCK_LOG="$WORK/mock.jsonl" \
  UNLOCK_CMD="$Q -d $DB -c \"update auth_pin set locked_until = now() - interval '1 second'\"" node tests/api-e2e.mjs
