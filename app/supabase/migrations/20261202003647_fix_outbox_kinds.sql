alter table public.outbox_jobs drop constraint if exists outbox_jobs_kind_check;
alter table public.outbox_jobs
  add constraint outbox_jobs_kind_check
  check (kind in ('discord_create', 'discord_edit', 'mail_decision'));
