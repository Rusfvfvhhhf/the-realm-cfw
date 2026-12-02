-- The Realm Cfw: Supabase backend schema.
-- Public data is readable through PostgREST. All writes and private data go
-- through authenticated Edge Functions using the service role.

create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table if not exists public.site_content (
  id smallint primary key check (id = 1),
  content jsonb not null,
  revision bigint not null default 0 check (revision >= 0),
  updated_at timestamptz not null default now()
);

alter table public.site_content enable row level security;
revoke all on table public.site_content from anon, authenticated;
grant select on table public.site_content to anon, authenticated;
drop policy if exists site_content_public_read on public.site_content;
create policy site_content_public_read
  on public.site_content
  for select
  to anon, authenticated
  using (id = 1);

create table if not exists public.content_revisions (
  id bigserial primary key,
  revision bigint not null unique,
  content jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.applications (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  email text not null,
  answers_json jsonb not null,
  origin_ip text,
  decided_at timestamptz,
  decision_note text,
  decided_by uuid,
  mail_status text,
  mail_error text,
  webhook_status text,
  webhook_error text,
  message_id text,
  webhook_url text
);

create index if not exists idx_applications_created on public.applications (created_at desc);
create index if not exists idx_applications_status on public.applications (status);

create table if not exists public.app_config (
  key text primary key,
  value text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists public.outbox_jobs (
  id bigserial primary key,
  application_id uuid not null references public.applications(id) on delete cascade,
  kind text not null check (kind in ('discord_create', 'discord_edit', 'mail_decision')),
  payload_json jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'running', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0,
  max_attempts integer not null default 3,
  next_attempt_at bigint not null default 0,
  locked_at bigint,
  last_error text not null default '',
  idempotency_key text not null unique,
  created_at bigint not null,
  updated_at bigint not null
);

create index if not exists idx_outbox_jobs_due on public.outbox_jobs (status, next_attempt_at, id);

create table if not exists public.rate_limit_buckets (
  key text primary key,
  bucket text not null,
  window_start bigint not null,
  count integer not null,
  blocked_until bigint not null default 0,
  updated_at bigint not null
);

create index if not exists idx_rate_limit_buckets_updated on public.rate_limit_buckets (updated_at);

create table if not exists public.audit_log (
  id bigserial primary key,
  event_type text not null,
  subject_id text not null,
  detail_json jsonb not null default '{}'::jsonb,
  actor_id uuid,
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_log_created on public.audit_log (created_at desc);

create table if not exists public.admin_users (
  user_id uuid primary key,
  email text not null unique,
  permissions text[] not null default '{}'::text[],
  disabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint admin_users_permissions_known check (
    permissions <@ array[
      'content.read', 'content.write', 'media.write',
      'applications.read', 'applications.decide',
      'integrations.read', 'integrations.write', 'admins.manage'
    ]::text[]
  )
);

alter table public.content_revisions enable row level security;
alter table public.applications enable row level security;
alter table public.app_config enable row level security;
alter table public.outbox_jobs enable row level security;
alter table public.rate_limit_buckets enable row level security;
alter table public.audit_log enable row level security;
alter table public.admin_users enable row level security;

revoke all on table public.content_revisions from anon, authenticated;
revoke all on table public.applications from anon, authenticated;
revoke all on table public.app_config from anon, authenticated;
revoke all on table public.outbox_jobs from anon, authenticated;
revoke all on table public.rate_limit_buckets from anon, authenticated;
revoke all on table public.audit_log from anon, authenticated;
revoke all on table public.admin_users from anon, authenticated;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists admin_users_set_updated_at on public.admin_users;
create trigger admin_users_set_updated_at
before update on public.admin_users
for each row execute function public.set_updated_at();

create or replace function public.save_site_content(
  p_base_revision bigint,
  p_content jsonb
)
returns table(revision bigint, updated_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  next_revision bigint;
  saved_at timestamptz := now();
begin
  if jsonb_typeof(p_content) <> 'object' then
    raise exception 'CONTENT_INVALID' using errcode = '22023';
  end if;

  update public.site_content
     set content = p_content,
         revision = p_base_revision + 1,
         updated_at = saved_at
   where id = 1
     and revision = p_base_revision;

  if not found then
    raise exception 'REVISION_CONFLICT' using errcode = '40001';
  end if;

  next_revision := p_base_revision + 1;
  insert into public.content_revisions(revision, content, created_at)
  values (next_revision, p_content, saved_at);

  delete from public.content_revisions
  where id not in (
    select id from public.content_revisions order by revision desc limit 20
  );

  return query select next_revision, saved_at;
end;
$$;

revoke all on function public.save_site_content(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.save_site_content(bigint, jsonb) to service_role;

create or replace function public.consume_rate_limit(
  p_key text,
  p_bucket text,
  p_max integer,
  p_window_ms bigint,
  p_block_ms bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now bigint := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_row public.rate_limit_buckets%rowtype;
  v_blocked boolean := false;
  v_retry integer := 0;
begin
  insert into public.rate_limit_buckets(key, bucket, window_start, count, blocked_until, updated_at)
  values (p_key, p_bucket, v_now, 0, 0, v_now)
  on conflict (key) do nothing;

  select * into v_row
    from public.rate_limit_buckets
   where key = p_key and bucket = p_bucket
   for update;

  if not found then
    return jsonb_build_object('blocked', false, 'retryAfter', 0, 'remaining', p_max - 1);
  end if;

  if v_row.blocked_until > v_now then
    v_blocked := true;
    v_retry := ceil((v_row.blocked_until - v_now) / 1000.0)::integer;
  elsif v_now >= v_row.window_start + p_window_ms then
    v_row.count := 1;
    v_row.window_start := v_now;
    v_row.blocked_until := 0;
  else
    v_row.count := v_row.count + 1;
    if v_row.count >= p_max then
      v_blocked := true;
      v_row.blocked_until := v_now + p_block_ms;
      v_retry := ceil(p_block_ms / 1000.0)::integer;
    end if;
  end if;

  update public.rate_limit_buckets
     set window_start = v_row.window_start,
         count = v_row.count,
         blocked_until = v_row.blocked_until,
         updated_at = v_now
   where key = p_key and bucket = p_bucket;

  delete from public.rate_limit_buckets
   where updated_at < v_now - 86400000;

  return jsonb_build_object(
    'blocked', v_blocked,
    'retryAfter', v_retry,
    'remaining', greatest(0, p_max - v_row.count)
  );
end;
$$;

revoke all on function public.consume_rate_limit(text, text, integer, bigint, bigint) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, text, integer, bigint, bigint) to service_role;

create or replace function public.claim_outbox_job(p_now bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.outbox_jobs%rowtype;
begin
  select * into v_job
    from public.outbox_jobs
   where status = 'pending'
     and next_attempt_at <= p_now
   order by next_attempt_at, id
   for update skip locked
   limit 1;

  if not found then return null; end if;

  update public.outbox_jobs
     set status = 'running', attempts = attempts + 1, locked_at = p_now, updated_at = p_now
   where id = v_job.id;

  v_job.status := 'running';
  v_job.attempts := v_job.attempts + 1;
  v_job.locked_at := p_now;
  v_job.updated_at := p_now;
  return to_jsonb(v_job);
end;
$$;

revoke all on function public.claim_outbox_job(bigint) from public, anon, authenticated;
grant execute on function public.claim_outbox_job(bigint) to service_role;

create or replace function public.finish_outbox_job(
  p_id bigint,
  p_status text,
  p_next_attempt_at bigint,
  p_last_error text,
  p_now bigint
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.outbox_jobs
     set status = p_status,
         next_attempt_at = p_next_attempt_at,
         locked_at = null,
         last_error = coalesce(p_last_error, ''),
         updated_at = p_now
   where id = p_id;
end;
$$;

revoke all on function public.finish_outbox_job(bigint, text, bigint, text, bigint) from public, anon, authenticated;
grant execute on function public.finish_outbox_job(bigint, text, bigint, text, bigint) to service_role;

create or replace function public.requeue_interrupted_outbox_jobs()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare v_count integer;
begin
  update public.outbox_jobs
     set status = 'pending', locked_at = null, updated_at = floor(extract(epoch from clock_timestamp()) * 1000)::bigint
   where status = 'running';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.requeue_interrupted_outbox_jobs() from public, anon, authenticated;
grant execute on function public.requeue_interrupted_outbox_jobs() to service_role;

create or replace function public.set_app_secret(p_name text, p_value text)
returns void
language plpgsql
security definer
set search_path = public, vault
as $$
declare v_id uuid;
begin
  if p_name not in ('discord_webhook_url', 'mail_api_key', 'decision_secret') then
    raise exception 'SECRET_NAME_INVALID';
  end if;

  select id into v_id from vault.secrets where name = p_name limit 1;
  if v_id is null then
    perform vault.create_secret(p_value, p_name, 'The Realm Cfw managed secret');
  else
    perform vault.update_secret(v_id, p_value, p_name, 'The Realm Cfw managed secret');
  end if;
end;
$$;

revoke all on function public.set_app_secret(text, text) from public, anon, authenticated;
grant execute on function public.set_app_secret(text, text) to service_role;

create or replace function public.get_app_secret(p_name text)
returns text
language sql
security definer
set search_path = public, vault
as $$
  select decrypted_secret from vault.decrypted_secrets where name = p_name limit 1;
$$;

revoke all on function public.get_app_secret(text) from public, anon, authenticated;
grant execute on function public.get_app_secret(text) to service_role;

create or replace function public.has_app_secret(p_name text)
returns boolean
language sql
security definer
set search_path = public, vault
as $$
  select exists(select 1 from vault.decrypted_secrets where name = p_name);
$$;

revoke all on function public.has_app_secret(text) from public, anon, authenticated;
grant execute on function public.has_app_secret(text) to service_role;

create or replace function public.validate_internal_secret(p_name text, p_value text)
returns boolean
language plpgsql
security definer
set search_path = public, vault
as $$
declare v_secret text;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = p_name limit 1;
  return v_secret is not null and v_secret = p_value;
end;
$$;

revoke all on function public.validate_internal_secret(text, text) from public, anon, authenticated;
grant execute on function public.validate_internal_secret(text, text) to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('site-media', 'site-media', true, 5242880, array['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

revoke insert, update, delete, truncate on storage.objects from anon, authenticated;
grant select on storage.objects to anon, authenticated;

-- Internal scheduler secret is generated inside Postgres; only its hash is stored
-- outside Vault and the actual secret never enters the repository.
select vault.create_secret(gen_random_uuid()::text, 'realm_outbox_token', 'Cron token for realm-outbox')
where not exists (select 1 from vault.secrets where name = 'realm_outbox_token');

insert into public.app_config(key, value)
values ('activation_mail_from', ''),
       ('activation_mail_provider', ''),
       ('activation_public_url', 'https://the-realm-cfw.github.io'),
       ('webhook_url', '')
on conflict (key) do nothing;


