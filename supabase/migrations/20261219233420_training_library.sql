-- Training library: a private bucket, document metadata and immutable versions.
-- Rollback: disable the UI; retain tables and bucket until files are exported.
begin;

create table public.training_materials (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  category text not null check (char_length(btrim(category)) between 1 and 60),
  training_date date not null,
  description text not null default '' check (char_length(description) <= 1000),
  pinned boolean not null default false,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.training_material_versions (
  id uuid primary key default gen_random_uuid(),
  material_id uuid not null references public.training_materials(id) on delete restrict,
  version integer not null check (version > 0),
  storage_path text unique,
  original_filename text,
  mime_type text,
  file_size bigint,
  external_url text,
  created_at timestamptz not null default now(),
  unique(material_id, version),
  check (
    (storage_path is not null and original_filename is not null
      and char_length(original_filename) between 1 and 200
      and mime_type is not null and file_size is not null and file_size between 1 and 26214400
      and external_url is null)
    or
    (storage_path is null and original_filename is null and mime_type is null
      and file_size is null and external_url is not null and external_url ~ '^https://[^[:space:]]+$'
      and char_length(external_url) <= 2000)
  )
);
create index training_materials_order_idx on public.training_materials(archived, pinned desc, training_date desc);
alter table public.training_materials enable row level security;
alter table public.training_material_versions enable row level security;

revoke all on public.training_materials, public.training_material_versions from anon, authenticated;
grant select, insert, update on public.training_materials to authenticated;
grant select, insert on public.training_material_versions to authenticated;

create policy training_materials_read on public.training_materials
  for select to authenticated using (
    (select app_private.has_role('admin'))
    or (not archived and (select app_private.has_role('coordinator')))
  );
create policy training_materials_admin_insert on public.training_materials
  for insert to authenticated with check ((select app_private.has_role('admin')));
create policy training_materials_admin_update on public.training_materials
  for update to authenticated using ((select app_private.has_role('admin')))
  with check ((select app_private.has_role('admin')));
create policy training_versions_read on public.training_material_versions
  for select to authenticated using (
    exists (select 1 from public.training_materials m where m.id = material_id)
  );

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('training-materials', 'training-materials', false, 26214400, array[
  'application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/jpeg', 'image/png', 'image/webp', 'image/gif'
]);

create policy training_objects_read on storage.objects for select to authenticated using (
  bucket_id = 'training-materials' and (
    (select app_private.has_role('admin'))
    or exists (select 1 from public.training_material_versions v where v.storage_path = name)
  )
);
create policy training_objects_upload on storage.objects for insert to authenticated with check (
  bucket_id = 'training-materials'
  and (select app_private.has_role('admin'))
  and split_part(name, '/', 1) = (select auth.uid())::text
  and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.[a-z0-9]+$'
);
-- Only failed/unpublished uploads may be removed; historical files stay immutable.
create policy training_objects_cleanup on storage.objects for delete to authenticated using (
  bucket_id = 'training-materials'
  and (select app_private.has_role('admin'))
  and split_part(name, '/', 1) = (select auth.uid())::text
  and not exists (select 1 from public.training_material_versions v where v.storage_path = name)
);

-- Break the policy dependency cycle (objects -> versions -> objects).
-- This narrowly scoped, non-exposed helper checks only the current admin's upload.
create function app_private.training_upload_matches(p_path text, p_mime text, p_size bigint)
returns boolean language sql stable security definer set search_path = pg_catalog as $$
  select app_private.has_role('admin')
    and split_part(p_path, '/', 1) = auth.uid()::text
    and exists (
      select 1 from storage.objects o
      where o.bucket_id = 'training-materials' and o.name = p_path
        and o.metadata->>'mimetype' = p_mime and (o.metadata->>'size')::bigint = p_size
    );
$$;
revoke all on function app_private.training_upload_matches(text,text,bigint) from public, anon, authenticated;
grant execute on function app_private.training_upload_matches(text,text,bigint) to authenticated;
create policy training_versions_admin_insert on public.training_material_versions
  for insert to authenticated with check (
    (select app_private.has_role('admin'))
    and (storage_path is null or app_private.training_upload_matches(storage_path, mime_type, file_size))
  );

-- Atomic publication: lock the document before allocating the next version.
-- All writes run with the caller's privileges, including RLS.
create function public.publish_training_material(
  p_material_id uuid, p_title text, p_category text, p_training_date date,
  p_description text, p_pinned boolean, p_storage_path text,
  p_original_filename text, p_external_url text
) returns uuid language plpgsql security invoker set search_path = pg_catalog as $$
declare
  v_id uuid;
  v_version integer;
  v_size bigint;
  v_mime text;
begin
  if not app_private.has_role('admin') then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  if p_storage_path is not null then
    select (o.metadata->>'size')::bigint, o.metadata->>'mimetype' into v_size, v_mime
      from storage.objects o where o.bucket_id = 'training-materials' and o.name = p_storage_path;
    if not found or v_size is null or v_mime is null then raise exception 'Missing upload'; end if;
  end if;
  if p_material_id is null then
    insert into public.training_materials(title, category, training_date, description, pinned)
      values (btrim(p_title), btrim(p_category), p_training_date, btrim(p_description), p_pinned)
      returning id into v_id;
  else
    update public.training_materials set title=btrim(p_title), category=btrim(p_category),
      training_date=p_training_date, description=btrim(p_description), pinned=p_pinned, updated_at=now()
      where id=p_material_id and not archived returning id into v_id;
    if not found then raise exception 'Material not available'; end if;
  end if;
  select coalesce(max(version),0)+1 into v_version from public.training_material_versions where material_id=v_id;
  insert into public.training_material_versions(material_id, version, storage_path, original_filename, mime_type, file_size, external_url)
    values (v_id, v_version, p_storage_path, p_original_filename, v_mime, v_size, p_external_url);
  return v_id;
end;
$$;
revoke all on function public.publish_training_material(uuid,text,text,date,text,boolean,text,text,text) from public, anon, authenticated;
grant execute on function public.publish_training_material(uuid,text,text,date,text,boolean,text,text,text) to authenticated;
commit;
