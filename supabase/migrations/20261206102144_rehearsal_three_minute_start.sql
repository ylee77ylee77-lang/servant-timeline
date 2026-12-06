-- Shorter rehearsal only. Keep HH:mm minute alignment and a first task
-- strictly more than two and at most three minutes after start. No edits to
-- existing rehearsal snapshots, formal schedules, grants or admission.
create or replace function public.start_service_rehearsal(p_actor uuid,p_session uuid,p_service_type text)
returns uuid language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  v_id uuid;
  v_start timestamptz;
  v_anchor timestamptz;
  v_node_count bigint;
begin
  perform service_rehearsal_private.assert_admin(p_actor,p_session);
  if p_service_type is null or p_service_type not in ('六晚崇','主一堂','主二堂') then
    raise exception using errcode='22023',message='Invalid rehearsal template';
  end if;
  v_start := clock_timestamp();
  v_anchor := date_trunc('minute',v_start);
  insert into public.service_rehearsals(service_type,started_at,started_by)
    values(p_service_type,v_start,p_actor) returning id into v_id;
  -- Check-in rows are created only by the network-gated participant RPC.

  -- All nodes/items are copied using a single SQL statement snapshot.
  -- Invalid template times fail the NOT NULL constraint, rolling back the
  -- entire start. Source IDs are plain references, not foreign keys.
  with source_nodes as (
    select n.*,
      case when n.time ~ '^(0?[0-9]|1[0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
        then n.time::time end as normalized_time
    from public.timeline_nodes n
    where n.service_id is null and n.is_active and n.service_type=p_service_type
  ), copied_nodes as (
    insert into public.service_rehearsal_nodes(rehearsal_id,source_node_id,source_time,due_at,sort_order,content)
    select v_id,n.id,n.normalized_time,
      v_anchor + (3+2*(dense_rank() over(order by n.normalized_time)-1))*interval '1 minute',
      n.sort_order,
      jsonb_build_object('title',n.title,'assignee',n.assignee,'location',n.location,'details',n.details,
        'voice_reminder_enabled',n.voice_reminder_enabled,
        'reminder_pre5_enabled',n.reminder_pre5_enabled,'reminder_now_enabled',n.reminder_now_enabled,
        'voice_pre5_simple',n.voice_pre5_simple,'voice_pre5_standard',n.voice_pre5_standard,
        'voice_pre5_detailed',n.voice_pre5_detailed,'voice_now_simple',n.voice_now_simple,
        'voice_now_standard',n.voice_now_standard,'voice_now_detailed',n.voice_now_detailed)
    from source_nodes n
    returning id,rehearsal_id,source_node_id
  ), copied_items as (
    insert into public.service_rehearsal_items(rehearsal_id,node_id,source_item_id,text,details,sort_order)
    select n.rehearsal_id,n.id,i.id,i.text,i.details,coalesce(i.sort_order,0)
    from copied_nodes n join public.checklist_items i on i.node_id=n.source_node_id and i.is_active
    returning id
  )
  select count(*) into v_node_count from copied_nodes;
  if v_node_count=0 then
    raise exception using errcode='22023',message='Empty rehearsal template';
  end if;
  return v_id;
end;
$$;
