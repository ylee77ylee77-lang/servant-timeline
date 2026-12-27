-- Run on disposable local/QA DB; fixtures and simulated object metadata roll back.
begin;
do $$
declare
  a uuid := gen_random_uuid(); c uuid := gen_random_uuid(); v uuid := gen_random_uuid();
  inactive uuid := gen_random_uuid(); doc uuid; root_doc uuid; path text; orphan text; n integer;
  folder text := 'Test-'||a; empty_folder text := 'Empty-'||a; renamed text := 'Renamed-'||a;
  rpc text := 'public.publish_training_material(uuid,text,text,date,text,boolean,text,text,text)';
begin
  if exists(select 1 from storage.buckets where id='training-materials' and (public or file_size_limit <> 26214400))
    or not exists(select 1 from storage.buckets where id='training-materials') then
    raise exception 'Training bucket not private/bounded';
  end if;
  if has_table_privilege('anon','public.training_materials','SELECT')
    or has_table_privilege('anon','public.training_material_versions','SELECT')
    or has_table_privilege('anon','public.training_folders','SELECT')
    or has_table_privilege('authenticated','public.training_folders','DELETE')
    or has_function_privilege('anon',rpc,'EXECUTE')
    or has_table_privilege('authenticated','public.training_material_versions','UPDATE')
    or has_table_privilege('authenticated','public.training_material_versions','DELETE') then
    raise exception 'Training privileges too broad';
  end if;

  insert into auth.users(id,email,raw_user_meta_data) values
    (a,'training-admin-'||a||'@example.invalid','{"display_name":"Admin"}'),
    (c,'training-coordinator-'||c||'@example.invalid','{"display_name":"Coordinator"}'),
    (v,'training-volunteer-'||v||'@example.invalid','{"display_name":"Volunteer"}'),
    (inactive,'training-inactive-'||inactive||'@example.invalid','{"display_name":"Inactive"}');
  update public.profiles set is_active=true where id in(a,c,v);
  update public.profiles set is_active=false where id=inactive;
  insert into public.user_roles(user_id,role) values(a,'admin'),(c,'coordinator'),(v,'volunteer'),(inactive,'coordinator') on conflict do nothing;

  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub',a::text,true);
  insert into public.training_folders(name) values(folder),(empty_folder);
  if not exists(select 1 from public.training_folders where name=empty_folder) then raise exception 'Admin cannot see empty folder'; end if;
  begin
    insert into public.training_folders(name) values('全部檔案');
    raise exception 'Reserved folder name allowed';
  exception when insufficient_privilege then null;
  end;
  update public.training_folders set name='Forged sentinel' where name='未分類';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'Unclassified sentinel renamed'; end if;
  root_doc := public.publish_training_material(null,'Root training','未分類',current_date,'',false,null,null,'https://example.invalid/root');
  path := a::text || '/' || gen_random_uuid() || '.xlsx';
  orphan := a::text || '/' || gen_random_uuid() || '.pdf';
  insert into storage.objects(bucket_id,name,metadata) values
    ('training-materials',path,'{"size":128,"mimetype":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}'::jsonb),
    ('training-materials',orphan,'{"size":128,"mimetype":"application/pdf"}'::jsonb);
  doc := public.publish_training_material(null,'Test training',folder,current_date,'',true,path,'課程.xlsx',null);
  perform public.publish_training_material(doc,'Test training',folder,current_date,'',true,null,null,'https://example.invalid/video');
  if (select count(*) from public.training_material_versions where material_id=doc) <> 2 then raise exception 'Version history missing'; end if;
  -- Recent Storage versions prohibit direct SQL DELETE; actual removal must
  -- go through its HTTP API. The stable SQL test checks the cleanup boundary.
  if not exists(select 1 from pg_policies where schemaname='storage' and tablename='objects'
    and policyname='training_objects_cleanup' and cmd='DELETE'
    and qual like '%NOT%EXISTS%' and qual like '%training_material_versions%') then
    raise exception 'Cleanup policy does not protect published versions';
  end if;

  perform set_config('request.jwt.claim.sub',c::text,true);
  if not exists(select 1 from public.training_materials where id=doc)
    or (select count(*) from public.training_material_versions where material_id=doc)<>2
    or not exists(select 1 from storage.objects where bucket_id='training-materials' and name=path) then
    raise exception 'Coordinator cannot read published materials';
  end if;
  if not exists(select 1 from public.training_folders where name=folder)
    or exists(select 1 from public.training_folders where name in(empty_folder,'未分類'))
    or not exists(select 1 from public.training_materials where id=root_doc) then raise exception 'Coordinator folder visibility incorrect'; end if;
  begin
    insert into public.training_folders(name) values('Forged folder');
    raise exception 'Coordinator can create folder';
  exception when insufficient_privilege then null;
  end;
  update public.training_folders set name=renamed where name=folder;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'Coordinator can rename folder'; end if;
  if exists(select 1 from storage.objects where bucket_id='training-materials' and name=orphan) then raise exception 'Unpublished upload visible'; end if;
  begin
    perform public.publish_training_material(doc,'Forged',folder,current_date,'',false,null,null,'https://example.invalid/forged');
    raise exception 'Coordinator can publish';
  exception when insufficient_privilege then null;
  end;
  update public.training_materials set title='Forged' where id=doc;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'Coordinator can edit'; end if;
  begin
    insert into storage.objects(bucket_id,name,metadata) values ('training-materials',c::text||'/'||gen_random_uuid()||'.pdf','{"size":7,"mimetype":"application/pdf"}'::jsonb);
    raise exception 'Coordinator can upload';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub',v::text,true);
  if exists(select 1 from public.training_folders where name=folder)
    or exists(select 1 from public.training_materials where id=doc)
    or exists(select 1 from public.training_material_versions where material_id=doc)
    or exists(select 1 from storage.objects where bucket_id='training-materials' and name=path) then raise exception 'Volunteer can read'; end if;
  perform set_config('request.jwt.claim.sub',inactive::text,true);
  if exists(select 1 from public.training_folders where name=folder)
    or exists(select 1 from public.training_materials where id=doc)
    or exists(select 1 from storage.objects where bucket_id='training-materials' and name=path) then raise exception 'Inactive user can read'; end if;

  perform set_config('request.jwt.claim.sub',a::text,true);
  update public.training_folders set name=renamed where name=folder;
  if not exists(select 1 from public.training_materials where id=doc and category=renamed)
    or (select count(*) from public.training_material_versions where material_id=doc)<>2
    or not exists(select 1 from public.training_material_versions where material_id=doc and storage_path=path)
    then raise exception 'Rename lost material or file versions'; end if;
  update public.training_materials set archived=true where id=doc;
  perform set_config('request.jwt.claim.sub',c::text,true);
  if exists(select 1 from public.training_folders where name=renamed)
    or exists(select 1 from public.training_materials where id=doc)
    or exists(select 1 from public.training_material_versions where material_id=doc)
    or exists(select 1 from storage.objects where bucket_id='training-materials' and name=path) then raise exception 'Archived material visible'; end if;
  perform set_config('request.jwt.claim.sub',a::text,true);
  if not exists(select 1 from public.training_folders where name=renamed) then raise exception 'Admin cannot see empty folder after archiving'; end if;
  update public.training_materials set archived=false where id=doc;
  perform set_config('request.jwt.claim.sub',c::text,true);
  if not exists(select 1 from public.training_folders where name=renamed) or not exists(select 1 from storage.objects where bucket_id='training-materials' and name=path) then raise exception 'Republished material not readable'; end if;
  execute 'reset role';
  raise notice 'Training library RLS and version verification passed.';
end $$;
rollback;
