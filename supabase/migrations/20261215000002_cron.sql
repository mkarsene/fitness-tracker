-- Scheduler: every 5 minutes, call the `cron` Edge Function.
-- That function runs the daily Claude review (once per local day, at your
-- review time) and sends due Web Push reminders.
--
-- The URL and shared secret are read from Supabase Vault at run time, so no
-- secret lives in this file. Create them once (see README, step 5):
--   select vault.create_secret('https://<ref>.supabase.co/functions/v1/cron', 'cron_url');
--   select vault.create_secret('<same value as the CRON_SECRET function secret>', 'cron_secret');

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

select cron.schedule(
  'fitness-tick',
  '*/5 * * * *',
  $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'cron_url'),
    headers := jsonb_build_object(
                 'content-type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 120000
  )
  where exists (select 1 from vault.decrypted_secrets where name = 'cron_url');
  $$
);
