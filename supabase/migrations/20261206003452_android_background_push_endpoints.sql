-- CLI-generated migration filename 20261206003452; isolated CI 47588499599 passed.
-- Adds only a documented provider endpoint, with no changes to admission,
-- roles, time windows, delivery uniqueness, RLS, jobs, or existing data.
create function background_reminder_private.valid_push_endpoint(p_endpoint text)
returns boolean
language sql immutable strict security invoker
set search_path = pg_catalog
as $$
  select length(p_endpoint) <= 2048
    and p_endpoint !~ '[[:space:][:cntrl:]]'
    and p_endpoint ~ '^https://(web[.]push[.]apple[.]com/[A-Za-z0-9_-]+|fcm[.]googleapis[.]com/fcm/send/[A-Za-z0-9_:-]+)$';
$$;
revoke all on function background_reminder_private.valid_push_endpoint(text) from public, anon, authenticated;
grant execute on function background_reminder_private.valid_push_endpoint(text) to service_role;

alter table public.background_reminder_devices
  drop constraint background_reminder_devices_endpoint_check,
  add constraint background_reminder_devices_endpoint_check
    check (background_reminder_private.valid_push_endpoint(endpoint));
alter table background_reminder_private.admin_test_devices
  drop constraint admin_test_devices_endpoint_check,
  add constraint admin_test_devices_endpoint_check
    check (background_reminder_private.valid_push_endpoint(endpoint));
alter table service_rehearsal_private.devices
  drop constraint devices_endpoint_check,
  add constraint devices_endpoint_check
    check (background_reminder_private.valid_push_endpoint(endpoint));

-- The following definitions are copied from the preceding migrations.
-- Only their endpoint guard is replaced; original ACLs and invoker semantics
-- are preserved by CREATE OR REPLACE FUNCTION.
create or replace function public.register_background_reminder_device(
  p_user_id uuid, p_session_id uuid, p_service_type text, p_endpoint text,
  p_p256dh text, p_auth_secret text, p_at timestamptz default clock_timestamp()
)
returns table (device_id uuid, expires_at timestamptz)
language plpgsql volatile security invoker
set search_path = pg_catalog
as $$
declare
  binding record;
  target_service uuid;
begin
  if p_user_id is null or p_session_id is null or p_service_type is null or p_service_type not in ('六晚崇','主一堂','主二堂')
    or p_endpoint is null or not background_reminder_private.valid_push_endpoint(p_endpoint)
    or p_p256dh is null or p_p256dh !~ '^[A-Za-z0-9_-]{87}$'
    or p_auth_secret is null or p_auth_secret !~ '^[A-Za-z0-9_-]{22}$'
    or p_at is null then return; end if;
  if not background_reminder_private.session_is_live(p_user_id, p_session_id, p_at) then return; end if;
  select ws.id into target_service from public.worship_services ws
    where ws.service_date = (p_at at time zone 'Asia/Taipei')::date
      and ws.service_type = p_service_type and ws.status = 'published';
  if target_service is null then return; end if;
  select b.* into binding
    from public.background_reminder_open_bindings(p_at, p_user_id, target_service) b;
  if not found then return; end if;
  return query
    insert into public.background_reminder_devices as d (
      user_id, session_id, check_in_id, service_id, assignment_id, endpoint, p256dh,
      auth_secret, enabled, opted_in_at, expires_at, updated_at
    )
    values (p_user_id, p_session_id, binding.check_in_id, binding.service_id, binding.assignment_id,
      p_endpoint, p_p256dh, p_auth_secret, true, p_at,
      least(binding.closes_at, p_at + interval '12 hours'), p_at)
    on conflict (endpoint) do update set
      session_id = excluded.session_id,
      check_in_id = excluded.check_in_id, service_id = excluded.service_id,
      assignment_id = excluded.assignment_id, enabled = true,
      opted_in_at = case when d.enabled and d.expires_at > p_at
        and d.session_id = excluded.session_id
        and d.check_in_id = excluded.check_in_id and d.service_id = excluded.service_id
        and d.assignment_id = excluded.assignment_id then d.opted_in_at else p_at end,
      expires_at = case when d.enabled and d.expires_at > p_at
        and d.session_id = excluded.session_id
        and d.check_in_id = excluded.check_in_id and d.service_id = excluded.service_id
        and d.assignment_id = excluded.assignment_id then least(d.expires_at, excluded.expires_at)
        else excluded.expires_at end,
      updated_at = p_at
    where d.user_id = p_user_id and d.p256dh = p_p256dh
      and d.auth_secret = p_auth_secret and d.updated_at <= p_at
    returning d.id, d.expires_at;
end;
$$;

create or replace function public.register_admin_timeline_reminder_device(
 p_user_id uuid,p_session_id uuid,p_service_type text,p_endpoint text,
 p_p256dh text,p_auth_secret text,p_at timestamptz default clock_timestamp()
) returns table(device_id uuid,expires_at timestamptz)
language plpgsql volatile security invoker set search_path=pg_catalog as $$
declare
 local_date date := (p_at at time zone 'Asia/Taipei')::date;
 cutoff timestamptz;
begin
 if p_service_type is null or p_service_type not in ('六晚崇','主一堂','主二堂')
    or p_endpoint is null or not background_reminder_private.valid_push_endpoint(p_endpoint)
    or p_p256dh is null or p_p256dh !~ '^[A-Za-z0-9_-]{87}$'
    or p_auth_secret is null or p_auth_secret !~ '^[A-Za-z0-9_-]{22}$'
    or not background_reminder_private.admin_test_allowed(p_user_id,p_session_id,p_at) then return; end if;
 if exists(select 1 from public.background_reminder_devices d where d.endpoint=p_endpoint
     and (d.user_id<>p_user_id or d.p256dh<>p_p256dh or d.auth_secret<>p_auth_secret)) then return; end if;
 cutoff := least(p_at+interval '12 hours',((local_date+1)::timestamp at time zone 'Asia/Taipei'));
 return query insert into background_reminder_private.admin_test_devices as d
    (user_id,session_id,endpoint,p256dh,auth_secret,service_type,test_date,enabled,opted_in_at,expires_at,updated_at)
 values(p_user_id,p_session_id,p_endpoint,p_p256dh,p_auth_secret,p_service_type,local_date,true,p_at,cutoff,p_at)
 on conflict(endpoint) do update set session_id=excluded.session_id, service_type=excluded.service_type,
   test_date=excluded.test_date,enabled=true,
   opted_in_at=case when d.enabled and d.expires_at>p_at and d.session_id=excluded.session_id
     and d.service_type=excluded.service_type and d.test_date=excluded.test_date then d.opted_in_at else p_at end,
   expires_at=case when d.enabled and d.expires_at>p_at and d.session_id=excluded.session_id
     and d.service_type=excluded.service_type and d.test_date=excluded.test_date then least(d.expires_at,excluded.expires_at) else excluded.expires_at end,
   updated_at=p_at
 where d.user_id=p_user_id and d.p256dh=p_p256dh and d.auth_secret=p_auth_secret and d.updated_at<=p_at
 returning d.id,d.expires_at;
end;
$$;

create or replace function public.register_rehearsal_reminder_device(
 p_user_id uuid,p_session_id uuid,p_rehearsal_id uuid,p_endpoint text,p_p256dh text,p_auth_secret text
) returns table(device_id uuid)
language plpgsql volatile security invoker set search_path=pg_catalog as $$
declare v_now timestamptz; v_report timestamptz;
begin
 if p_endpoint is null or not background_reminder_private.valid_push_endpoint(p_endpoint)
  or p_p256dh is null or p_p256dh !~ '^[A-Za-z0-9_-]{87}$'
  or p_auth_secret is null or p_auth_secret !~ '^[A-Za-z0-9_-]{22}$' then return; end if;
 perform service_rehearsal_private.assert_open_for_write(p_user_id,p_session_id,p_rehearsal_id,true);
 v_now := clock_timestamp();
 select m.checked_in_at into v_report from public.service_rehearsal_members m
    where m.rehearsal_id=p_rehearsal_id and m.user_id=p_user_id;
 if not service_rehearsal_private.push_allowed(p_rehearsal_id,p_user_id,p_session_id,v_report,v_now) then return; end if;
 if exists(select 1 from public.background_reminder_devices d where d.endpoint=p_endpoint
       and (d.user_id<>p_user_id or d.p256dh<>p_p256dh or d.auth_secret<>p_auth_secret))
    or exists(select 1 from background_reminder_private.admin_test_devices d where d.endpoint=p_endpoint
       and (d.user_id<>p_user_id or d.p256dh<>p_p256dh or d.auth_secret<>p_auth_secret)) then return; end if;
 return query insert into service_rehearsal_private.devices as d
    (rehearsal_id,user_id,session_id,checked_in_at,endpoint,p256dh,auth_secret,enabled,opted_in_at,updated_at)
 values(p_rehearsal_id,p_user_id,p_session_id,v_report,p_endpoint,p_p256dh,p_auth_secret,true,v_now,v_now)
 on conflict(endpoint) do update set rehearsal_id=excluded.rehearsal_id,session_id=excluded.session_id,
   checked_in_at=excluded.checked_in_at,enabled=true,
   opted_in_at=case when d.enabled and d.rehearsal_id=excluded.rehearsal_id and d.session_id=excluded.session_id
      and d.checked_in_at=excluded.checked_in_at then d.opted_in_at else excluded.opted_in_at end,
   updated_at=excluded.updated_at
 where d.user_id=excluded.user_id and d.p256dh=excluded.p256dh and d.auth_secret=excluded.auth_secret
   and d.updated_at<=excluded.updated_at
 returning d.id;
end;
$$;
