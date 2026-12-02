create or replace function public.save_site_content(
  p_base_revision bigint,
  p_content jsonb
)
returns table(revision bigint, updated_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  next_revision bigint;
  saved_at timestamptz := now();
begin
  if jsonb_typeof(p_content) <> 'object' then
    raise exception 'CONTENT_INVALID' using errcode = '22023';
  end if;

  update public.site_content as sc
     set content = p_content,
         revision = p_base_revision + 1,
         updated_at = saved_at
   where sc.id = 1
     and sc.revision = p_base_revision;

  if not found then
    raise exception 'REVISION_CONFLICT' using errcode = '40001';
  end if;

  next_revision := p_base_revision + 1;
  insert into public.content_revisions(revision, content, created_at)
  values (next_revision, p_content, saved_at);

  delete from public.content_revisions as cr
  where cr.id not in (
    select id from public.content_revisions order by revision desc limit 20
  );

  return query select next_revision, saved_at;
end;
$$;

revoke all on function public.save_site_content(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.save_site_content(bigint, jsonb) to service_role;
