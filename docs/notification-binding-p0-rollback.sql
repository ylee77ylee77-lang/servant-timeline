-- MANUAL ROLLBACK CANDIDATE; not part of automatic migrations.
-- Approval and a verified rollback window are required. First stop new binding
-- API requests/dispatch and drain in-flight requests. A push already sent cannot
-- be recalled. Test this script against the reviewed database before use.
-- Explicit operator gate, in the same SQL session:
--   SET app.notification_binding_p0_rollback = 'approved';
-- This script disables only versioned endpoints, keeps device/delivery history,
-- restores the baseline functions, and NEVER re-enables a device automatically.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
do $$
begin
  if current_setting('app.notification_binding_p0_rollback', true) is distinct from 'approved' then
    raise exception 'P0 rollback is not approved in this session';
  end if;
  if to_regclass('background_reminder_private.binding_versions') is null
    or to_regprocedure('background_reminder_private.register_background_reminder_device(uuid,uuid,text,text,text,text,timestamptz)') is null
    or to_regprocedure('background_reminder_private.take_admin_timeline_reminder(uuid,timestamptz)') is null then
    raise exception 'Expected P0 objects not found; review state instead of forcing rollback';
  end if;
end;
$$;

update public.background_reminder_devices d set enabled = false, updated_at = clock_timestamp()
  from background_reminder_private.binding_versions v
  where v.endpoint = d.endpoint and v.user_id = d.user_id and d.enabled;
update background_reminder_private.admin_test_devices d set enabled = false, updated_at = clock_timestamp()
  from background_reminder_private.binding_versions v
  where v.endpoint = d.endpoint and v.user_id = d.user_id and d.enabled;
update service_rehearsal_private.devices d set enabled = false, updated_at = clock_timestamp()
  from background_reminder_private.binding_versions v
  where v.endpoint = d.endpoint and v.user_id = d.user_id and d.enabled;

drop function public.sync_background_reminder_binding(uuid,uuid,text,text,text,bigint,uuid,text,text,uuid,uuid);
drop function public.get_background_reminder_binding_state(uuid,uuid,text,text,text);
drop function background_reminder_private.sync_binding_at(uuid,uuid,text,text,text,bigint,uuid,text,text,uuid,uuid,timestamptz);
drop function background_reminder_private.get_binding_state_at(uuid,uuid,text,text,text,timestamptz);
drop function background_reminder_private.disable_owned_devices(uuid,text,timestamptz);
drop function public.register_background_reminder_device(uuid,uuid,text,text,text,text,timestamptz);
drop function public.register_admin_timeline_reminder_device(uuid,uuid,text,text,text,text,timestamptz);
drop function public.register_rehearsal_reminder_device(uuid,uuid,uuid,text,text,text);
drop function public.take_background_task_reminder(uuid,timestamptz);
drop function public.take_admin_timeline_reminder(uuid,timestamptz);

alter function background_reminder_private.register_background_reminder_device(uuid,uuid,text,text,text,text,timestamptz) set schema public;
alter function background_reminder_private.register_admin_timeline_reminder_device(uuid,uuid,text,text,text,text,timestamptz) set schema public;
alter function background_reminder_private.register_rehearsal_reminder_device(uuid,uuid,uuid,text,text,text) set schema public;
alter function background_reminder_private.take_background_task_reminder(uuid,timestamptz) set schema public;
alter function background_reminder_private.take_admin_timeline_reminder(uuid,timestamptz) set schema public;

create or replace function public.disable_background_reminder_device(
  p_user_id uuid, p_endpoint text, p_at timestamptz default clock_timestamp()
)
returns boolean
language sql volatile security invoker
set search_path = pg_catalog
as $$
  with disabled as (
    update public.background_reminder_devices d
      set enabled = false, updated_at = p_at
    where d.user_id = p_user_id and d.endpoint = p_endpoint
      and d.updated_at <= p_at
    returning d.id
  )
  select exists(select 1 from disabled);
$$;

create or replace function public.disable_admin_timeline_reminder_device(p_user_id uuid,p_endpoint text,p_at timestamptz default clock_timestamp())
returns boolean language sql volatile security invoker set search_path=pg_catalog as $$
 with stopped as (
  update background_reminder_private.admin_test_devices d set enabled=false,updated_at=p_at
  where d.user_id=p_user_id and d.endpoint=p_endpoint and d.updated_at<=p_at returning d.id
 ) select exists(select 1 from stopped);
$$;

create or replace function public.disable_rehearsal_reminder_device(p_user_id uuid,p_endpoint text)
returns boolean language plpgsql volatile security invoker set search_path=pg_catalog as $$
begin
 perform service_rehearsal_private.lock_participant(p_user_id);
 update service_rehearsal_private.devices set enabled=false,updated_at=clock_timestamp()
   where user_id=p_user_id and endpoint=p_endpoint and enabled;
 return found;
end;
$$;

create or replace function public.background_reminder_candidates(p_at timestamptz)
returns table (
  device_id uuid, user_id uuid, check_in_id uuid, assignment_id uuid,
  service_id uuid, timeline_node_id text, scheduled_at timestamptz,
  service_date date, service_type text, task_time text
)
language sql stable security invoker
set search_path = pg_catalog
as $$
  with open_services as (
    select d.id as device_id, b.user_id, b.check_in_id, b.assignment_id,
      b.service_id, d.opted_in_at, b.checked_in_at, b.service_date, b.service_type,
      b.role_label, b.lead_scope, b.deputy_scope
    from public.background_reminder_devices d
    join public.background_reminder_open_bindings(p_at) b
      on b.user_id = d.user_id and b.check_in_id = d.check_in_id
      and b.service_id = d.service_id and b.assignment_id = d.assignment_id
    where d.enabled and d.opted_in_at <= p_at and d.expires_at > p_at
      and background_reminder_private.session_is_live(d.user_id, d.session_id, p_at)
  ),
  timed_nodes as (
    select e.*, n.id as timeline_node_id, n.sort_order,
      case when n.time ~ '^(0?[0-9]|1[0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
        then (e.service_date + make_time(split_part(n.time, ':', 1)::integer,
          split_part(n.time, ':', 2)::integer, 0)) at time zone 'Asia/Taipei'
      end as scheduled_at
    from open_services e
    join public.timeline_nodes n on n.is_active and (
      n.service_id = e.service_id
      or (n.service_id is null and n.service_type = e.service_type
        and not exists (
          select 1 from public.timeline_nodes snapshot
          where snapshot.service_id = e.service_id and snapshot.source_template_node_id = n.id
        ))
    )
    where (
      exists (
        select 1 from public.service_task_assignments m
        where m.service_id = e.service_id and m.assignment_id = e.assignment_id
          and m.timeline_node_id = n.id
      )
      or (
        -- Match the server's shared-timeline exception only for the verified
        -- lead coordinator. Other unresolved placeholder roles fail closed.
        e.lead_scope and e.role_label = '待分派'
        and not exists (
          select 1 from public.service_task_assignments m
          where m.service_id = e.service_id and m.assignment_id = e.assignment_id
        )
      )
    )
    and (not e.deputy_scope or lower(concat_ws(' ', n.title, n.assignee, n.location, n.details))
      ~ '三樓|3樓|3f|三層|副總招|副總召')
  ),
  distinct_blocks as (
    select distinct on (n.device_id, n.service_id, n.scheduled_at) n.*
    from timed_nodes n
    where n.scheduled_at is not null
    order by n.device_id, n.service_id, n.scheduled_at, n.sort_order desc, n.timeline_node_id desc
  ),
  numbered as (
    select b.*, row_number() over (
      partition by b.device_id, b.service_id order by b.scheduled_at
    ) as block_number
    from distinct_blocks b
  )
  select b.device_id, b.user_id, b.check_in_id, b.assignment_id, b.service_id,
    b.timeline_node_id, b.scheduled_at, b.service_date, b.service_type,
    to_char(b.scheduled_at at time zone 'Asia/Taipei', 'HH24:MI') as task_time
  from numbered b
  where b.block_number > 1
    and b.scheduled_at >= greatest(b.checked_in_at, b.opted_in_at)
    and b.scheduled_at <= p_at
    and b.scheduled_at >= p_at - interval '20 seconds';
$$;

create or replace function background_reminder_private.admin_test_blocks(p_service text,p_date date)
returns table(scheduled_at timestamptz)
language sql stable security invoker set search_path=pg_catalog as $$
 select b.scheduled_at from (
  select distinct case when n.time ~ '^(0?[0-9]|1[0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
    then (p_date+make_time(split_part(n.time,':',1)::integer,
      split_part(n.time,':',2)::integer,0)) at time zone 'Asia/Taipei' end as scheduled_at
  from public.timeline_nodes n
  where n.service_id is null and n.is_active and n.service_type=p_service
 ) b where b.scheduled_at is not null order by b.scheduled_at offset 1;
$$;

drop function background_reminder_private.fence_legacy_disable(uuid,text,text,timestamptz);
drop function background_reminder_private.owns_endpoint(uuid,text,text,text);
drop function background_reminder_private.lock_endpoint(text);
drop table background_reminder_private.binding_versions;
drop function background_reminder_private.subscription_fingerprint(text,text);
notify pgrst, 'reload schema';
commit;
