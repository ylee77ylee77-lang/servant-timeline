begin;
do $$
declare
  a uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); v uuid:=gen_random_uuid(); i uuid:=gen_random_uuid();
  n uuid:=gen_random_uuid(); old_notice uuid:=gen_random_uuid(); archived_notice uuid:=gen_random_uuid(); count_changed integer; today date:=(now() at time zone 'Asia/Taipei')::date;
begin
  if has_table_privilege('anon','public.service_announcements','SELECT') or has_table_privilege('authenticated','public.service_announcements','DELETE') then raise exception 'Privileges too broad'; end if;
  insert into auth.users(id,email,raw_user_meta_data) values
    (a,a||'@announcement.invalid','{}'),(c,c||'@announcement.invalid','{}'),(v,v||'@announcement.invalid','{}'),(i,i||'@announcement.invalid','{}');
  update public.profiles set is_active=true where id in(a,c,v);
  update public.profiles set is_active=false where id=i;
  insert into public.user_roles(user_id,role) values(a,'admin'),(c,'coordinator'),(v,'volunteer'),(i,'coordinator') on conflict do nothing;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub',a::text,true);
  insert into public.service_announcements(id,title,body,important,expires_on,archived) values
    (n,'Active','Content',true,today,false),(old_notice,'Expired','Content',true,today-1,false),(archived_notice,'Archived','Content',true,null,true);
  if (select count(*) from public.service_announcements where id in(n,old_notice,archived_notice))<>3 then raise exception 'Admin cannot review history'; end if;
  perform set_config('request.jwt.claim.sub',c::text,true);
  if (select count(*) from public.service_announcements where id in(n,old_notice,archived_notice))<>1 then raise exception 'Coordinator feed incorrect'; end if;
  if not exists(select 1 from public.service_announcements where id=n) then raise exception 'Inclusive expiry incorrect'; end if;
  update public.service_announcements set title='forged' where id=n; get diagnostics count_changed=row_count;
  if count_changed<>0 then raise exception 'Coordinator can edit'; end if;
  begin insert into public.service_announcements(title,body) values('unauthorized','unauthorized'); raise exception 'Coordinator can publish'; exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',v::text,true);
  if exists(select 1 from public.service_announcements where id in(n,old_notice,archived_notice)) then raise exception 'Volunteer can read'; end if;
  perform set_config('request.jwt.claim.sub',i::text,true);
  if exists(select 1 from public.service_announcements where id in(n,old_notice,archived_notice)) then raise exception 'Inactive can read'; end if;
  perform set_config('request.jwt.claim.sub',a::text,true);
  update public.service_announcements set archived=true where id=n;
  perform set_config('request.jwt.claim.sub',c::text,true);
  if exists(select 1 from public.service_announcements where id=n) then raise exception 'Archived content visible'; end if;
  perform set_config('request.jwt.claim.sub',a::text,true);
  update public.service_announcements set archived=false where id=n;
  perform set_config('request.jwt.claim.sub',c::text,true);
  if not exists(select 1 from public.service_announcements where id=n) then raise exception 'Republish failed'; end if;
  execute 'reset role';
end $$;
rollback;
