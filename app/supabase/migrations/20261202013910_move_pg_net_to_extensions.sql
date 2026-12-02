select cron.unschedule('realm-outbox-every-minute');
drop extension if exists pg_net;
create extension pg_net with schema extensions;
select cron.schedule(
  'realm-outbox-every-minute',
  '* * * * *',
  $job$
  select net.http_post(
    url := 'https://ptpwevfeppuzkpmojjqd.supabase.co/functions/v1/realm-outbox',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-realm-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'realm_outbox_token' limit 1)
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000
  );
  $job$
);

