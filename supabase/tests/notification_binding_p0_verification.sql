-- DISPOSABLE LOCAL DATABASE ONLY. This is a mutating fixture test, not a
-- production diagnostic. No real push provider, HTTP request or cron call.
begin;

do $$
declare
  a uuid := gen_random_uuid();
  other_user uuid := gen_random_uuid();
  sa uuid := gen_random_uuid();
  so uuid := gen_random_uuid();
  ep text := 'https://web.push.apple.com/p0-' || gen_random_uuid()::text;
  legacy_ep text := 'https://web.push.apple.com/p0-legacy-' || gen_random_uuid()::text;
  rehearsal_ep text := 'https://web.push.apple.com/p0-rehearsal-' || gen_random_uuid()::text;
  i1 uuid := gen_random_uuid();
  i2 uuid := gen_random_uuid();
  off_intent uuid := gen_random_uuid();
  rehearsal_intent uuid := gen_random_uuid();
  eligibility_intent uuid;
  r record;
  opt timestamptz := '2030-01-06 10:30:00+08';
  due timestamptz := '2030-01-06 11:00:00+08';
  today date := (current_timestamp at time zone 'Asia/Taipei')::date;
  svc uuid := gen_random_uuid();
  assn uuid := gen_random_uuid();
  report uuid := gen_random_uuid();
  rehearsal uuid := gen_random_uuid();
  admin_device uuid;
  formal_device uuid;
  event_id uuid;
  first_opt_in timestamptz;
  rehearsal_opt_in timestamptz;
  version_before bigint;
begin
  if has_table_privilege('anon', 'background_reminder_private.binding_versions', 'select')
    or has_table_privilege('authenticated', 'background_reminder_private.binding_versions', 'insert')
    or has_function_privilege('authenticated', 'public.get_background_reminder_binding_state(uuid,uuid,text,text,text)', 'execute')
    or has_function_privilege('anon', 'public.sync_background_reminder_binding(uuid,uuid,text,text,text,bigint,uuid,text,text,uuid,uuid)', 'execute')
    or has_function_privilege('authenticated', 'background_reminder_private.sync_binding_at(uuid,uuid,text,text,text,bigint,uuid,text,text,uuid,uuid,timestamptz)', 'execute')
    or not has_function_privilege('service_role', 'public.sync_background_reminder_binding(uuid,uuid,text,text,text,bigint,uuid,text,text,uuid,uuid)', 'execute')
    or not has_function_privilege('service_role', 'public.get_background_reminder_binding_state(uuid,uuid,text,text,text)', 'execute')
    or not (select c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'background_reminder_private' and c.relname = 'binding_versions')
  then raise exception 'P0 state and RPCs must retain server-only privileges and RLS'; end if;

  insert into auth.users(id,email,raw_user_meta_data) values
    (a,'p0-admin-'||a||'@example.invalid','{"display_name":"P0 admin"}'),
    (other_user,'p0-other-'||other_user||'@example.invalid','{"display_name":"P0 other"}');
  insert into auth.sessions(id,user_id,created_at,updated_at) values(sa,a,opt,opt),(so,other_user,opt,opt);
  update public.profiles set is_active = true where id in (a,other_user);
  insert into public.user_roles(user_id,role) values(a,'admin'),(other_user,'volunteer') on conflict do nothing;
  update public.timeline_nodes set is_active = false where service_id is null and service_type in ('主一堂','主二堂');
  insert into public.timeline_nodes(id,service_type,time,title,sort_order,is_active) values
    ('__p0_first_a__','主一堂','11:00','主一堂第一節點',0,true),
    ('__p0_first_b__','主二堂','11:00','主二堂第一節點',0,true),
    ('__p0_same_minute__','主二堂','11:00','主二堂同分鐘',1,true),
    ('__p0_next_b__','主二堂','11:25','主二堂下一節點',2,true);

  select * into r from background_reminder_private.get_binding_state_at(a,sa,ep,repeat('A',87),repeat('B',22),opt);
  if r.outcome <> 'disabled' or r.revision <> 0 or r.intent_id is not null or r.enabled
    or exists(select 1 from background_reminder_private.binding_versions v where v.endpoint = ep)
  then raise exception 'Binding-state read must not enroll an unversioned endpoint'; end if;

  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),0,i1,'admin-test','主一堂',null,null,opt);
  if r.outcome <> 'bound' or not r.enabled or r.revision <> 1 or r.intent_id <> i1
    or r.mode <> 'admin-test' or r.service_type <> '主一堂' or r.service_date <> date '2030-01-06'
    or r.check_in_id is not null or r.rehearsal_id is not null or r.expires_at is null
  then raise exception 'Server must acknowledge the actual admin binding'; end if;
  select d.id,d.opted_in_at into admin_device,first_opt_in from background_reminder_private.admin_test_devices d where d.endpoint = ep;

  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),0,i1,'admin-test','主一堂',null,null,opt+interval '1 minute');
  if r.revision <> 1 or r.outcome <> 'bound'
    or (select d.opted_in_at from background_reminder_private.admin_test_devices d where d.id = admin_device) <> first_opt_in
  then raise exception 'Lost-response retry must be idempotent and preserve opt-in'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),1,i1,'admin-test','主二堂',null,null,opt+interval '2 minutes');
  if r.outcome <> 'denied' then raise exception 'An intent ID must not be reused for a different target'; end if;

  select * into r from background_reminder_private.get_binding_state_at(other_user,so,ep,repeat('A',87),repeat('B',22),opt);
  if r.outcome <> 'denied' or r.revision <> 0 or r.service_type is not null
  then raise exception 'Foreign endpoint state must not be disclosed'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,so,ep,repeat('A',87),repeat('B',22),1,gen_random_uuid(),'off',null,null,null,opt);
  if r.outcome <> 'denied' then raise exception 'A foreign session must not revoke a binding'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('C',87),repeat('B',22),1,gen_random_uuid(),'off',null,null,null,opt);
  if r.outcome <> 'denied' then raise exception 'Changed subscription keys must not adopt or revoke a binding'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),1,gen_random_uuid(),'formal','主一堂',null,null,opt);
  if r.outcome <> 'denied' then raise exception 'Formal mode requires an explicit expected check-in'; end if;

  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),0,i2,'admin-test','主二堂',null,null,opt+interval '3 minutes');
  if r.outcome <> 'conflict' or r.revision <> 1 or r.service_type <> '主一堂'
  then raise exception 'A stale request must be rejected without mutation'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),1,i2,'admin-test','主二堂',null,null,opt+interval '4 minutes');
  if r.outcome <> 'bound' or r.revision <> 2 or r.service_type <> '主二堂'
    or (select d.id from background_reminder_private.admin_test_devices d where d.endpoint = ep) <> admin_device
    or exists(select 1 from public.service_check_ins ci where ci.user_id = a)
  then raise exception '主二堂 switch must update the server binding without creating formal check-in'; end if;
  if (select count(*) from background_reminder_private.admin_test_candidates(due+interval '5 seconds') c
    where c.device_id = admin_device and c.service_type = '主二堂') <> 1
    or exists(select 1 from background_reminder_private.admin_test_candidates(due+interval '5 seconds') c
      where c.device_id = admin_device and c.service_type = '主一堂')
  then raise exception '11:00 must be one 主二堂 first-block reminder, not 主一堂'; end if;
  if (select count(*) from background_reminder_private.admin_test_candidates(due+interval '20 seconds') c where c.device_id = admin_device) <> 1
    or exists(select 1 from background_reminder_private.admin_test_candidates(due+interval '20.001 seconds') c where c.device_id = admin_device)
  then raise exception 'Admin 20-second window must remain unchanged at its boundary'; end if;

  if exists(select 1 from public.register_admin_timeline_reminder_device(a,sa,'主一堂',ep,repeat('A',87),repeat('B',22),opt+interval '5 minutes'))
    or not exists(select 1 from public.register_admin_timeline_reminder_device(a,sa,'主一堂',legacy_ep,repeat('A',87),repeat('B',22),opt+interval '5 minutes'))
  then raise exception 'Legacy registrations must be fenced only after endpoint upgrade'; end if;
  perform public.disable_rehearsal_reminder_device(a,ep);
  if (select v.revision from background_reminder_private.binding_versions v where v.endpoint = ep) <> 2
  then raise exception 'Legacy cleanup of another mode must not disable a managed admin binding'; end if;

  perform public.claim_admin_timeline_reminders(due,50);
  select l.id into event_id from background_reminder_private.admin_test_deliveries l
    where l.device_id = admin_device and l.service_type = '主二堂' and l.scheduled_at = due;
  if event_id is null then raise exception 'Expected a due claim for OFF race test'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),2,off_intent,'off',null,null,null,due+interval '1 second');
  if r.outcome <> 'disabled' or r.enabled or r.revision <> 3 or r.mode <> 'off'
    or r.service_type is not null or r.expires_at is not null
    or exists(select 1 from public.take_admin_timeline_reminder(event_id,due+interval '2 seconds'))
  then raise exception 'OFF must fence old requests and stop an untaken claim'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),2,off_intent,'off',null,null,null,due+interval '2 seconds');
  if r.revision <> 3 then raise exception 'Repeated OFF must remain idempotent'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),2,i2,'admin-test','主二堂',null,null,due+interval '2 seconds');
  if r.outcome <> 'conflict' or r.enabled then raise exception 'Delayed ON must not undo OFF'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),3,gen_random_uuid(),'admin-test','主二堂',null,null,due+interval '3 seconds');
  if r.revision <> 4 or not r.enabled
    or exists(select 1 from background_reminder_private.admin_test_candidates(due+interval '4 seconds') c where c.device_id = admin_device)
    or (select count(*) from background_reminder_private.admin_test_candidates(due+interval '25 minutes 5 seconds') c where c.device_id = admin_device) <> 1
  then raise exception 'Re-enable may send future nodes, never pre-consent catch-up'; end if;

  perform public.disable_admin_timeline_reminder_device(a,ep,due+interval '4 seconds');
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),4,gen_random_uuid(),'admin-test','主一堂',null,null,due+interval '5 seconds');
  if r.outcome <> 'conflict' or r.revision <> 5 or r.enabled
  then raise exception 'Legacy OFF must also invalidate pending CAS writes'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),5,gen_random_uuid(),'admin-test','主一堂',null,null,due+interval '6 seconds');
  if r.revision <> 6 or not r.enabled then raise exception 'A new deliberate ON may bind after OFF'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),6,gen_random_uuid(),'formal','主二堂',gen_random_uuid(),null,due+interval '1 minute');
  if r.outcome <> 'blocked' or r.revision <> 7 or r.enabled or r.reason <> 'check_in_mismatch'
    or exists(select 1 from background_reminder_private.admin_test_devices d where d.endpoint = ep and d.enabled)
  then raise exception 'Unavailable target must commit OFF, never retain the old service or fall back'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),7,gen_random_uuid(),'admin-test','主二堂',null,null,due+interval '2 minutes');
  if r.revision <> 8 or not r.enabled then raise exception 'Explicit admin target must be recoverable'; end if;
  eligibility_intent := r.intent_id;
  delete from public.user_roles where user_id = a and role = 'admin';
  select * into r from background_reminder_private.get_binding_state_at(a,sa,ep,repeat('A',87),repeat('B',22),due+interval '2 minutes');
  if r.enabled or r.mode <> 'off' then raise exception 'Acknowledgement must recheck demoted admin eligibility'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),7,eligibility_intent,'admin-test','主二堂',null,null,due+interval '2 minutes 1 second');
  if r.outcome <> 'blocked' or r.revision <> 9 then raise exception 'Idempotent retry after eligibility loss must persist OFF'; end if;
  insert into public.user_roles(user_id,role) values(a,'admin');
  if exists(select 1 from background_reminder_private.admin_test_devices d where d.endpoint = ep and d.enabled)
    or exists(select 1 from background_reminder_private.admin_test_candidates(due+interval '25 minutes') c where c.device_id = admin_device)
  then raise exception 'Restored eligibility must not revive a blocked old binding'; end if;
  select * into r from background_reminder_private.sync_binding_at(other_user,so,legacy_ep||'-denied',repeat('A',87),repeat('B',22),0,gen_random_uuid(),'admin-test','主二堂',null,null,due);
  if r.outcome <> 'blocked' or r.enabled then raise exception 'A volunteer must not register admin-test mode'; end if;

  -- Preserve original check-in insert validations by using the real local date,
  -- then retimestamp only isolated fixtures to a fixed Sunday, as prior tests do.
  insert into public.worship_services(id,service_date,service_type,starts_at,status)
    values(svc,today,'__p0_service__',(today+time '11:00') at time zone 'Asia/Taipei','published');
  insert into public.service_assignments(id,service_id,user_id,role_label) values(assn,svc,a,'總招');
  insert into public.service_check_ins(id,service_id,user_id,assignment_id,checked_in_at)
    values(report,svc,a,assn,(today+time '10:00') at time zone 'Asia/Taipei');
  update public.worship_services set service_date = date '2030-01-06', service_type = '主二堂',
    starts_at = '2030-01-06 11:00:00+08' where id = svc;
  update public.service_check_ins set checked_in_at = opt where id = report;
  insert into public.timeline_nodes(id,service_id,service_type,time,title,sort_order,is_active) values
    ('__p0_formal_only__',svc,'主二堂','11:25','第一個且唯一時間區塊',0,true),
    ('__p0_formal_same__',svc,'主二堂','11:25','同分鐘第二項任務',1,true);
  insert into public.service_task_assignments(service_id,assignment_id,timeline_node_id) values
    (svc,assn,'__p0_formal_only__'),(svc,assn,'__p0_formal_same__');

  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),9,gen_random_uuid(),'formal','主二堂',gen_random_uuid(),null,due+interval '3 minutes');
  if r.outcome <> 'blocked' or r.revision <> 10 then raise exception 'An expected check-in mismatch must not bind a different record'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),10,gen_random_uuid(),'formal','主二堂',report,null,due+interval '4 minutes');
  if r.outcome <> 'bound' or r.revision <> 11 or r.check_in_id <> report or r.service_type <> '主二堂'
    or r.expires_at is distinct from '2030-01-06 12:45:00+08'::timestamptz
    or exists(select 1 from background_reminder_private.admin_test_devices d where d.endpoint = ep and d.enabled)
  then raise exception 'Formal acknowledgement must match DB check-in and original cutoff'; end if;
  select d.id into formal_device from public.background_reminder_devices d where d.endpoint = ep;
  if (select count(*) from public.background_reminder_candidates('2030-01-06 11:25:00+08') c where c.device_id = formal_device) <> 1
    or (select count(*) from public.background_reminder_candidates('2030-01-06 11:25:20+08') c where c.device_id = formal_device) <> 1
    or exists(select 1 from public.background_reminder_candidates('2030-01-06 11:25:20.001+08') c where c.device_id = formal_device)
  then raise exception 'Single/first formal time block must send once within the unchanged 20 seconds'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),11,gen_random_uuid(),'formal','主一堂',report,null,due+interval '5 minutes');
  if r.outcome <> 'blocked' or r.revision <> 12 or r.enabled then raise exception 'Wrong formal service must stop instead of silently switching modes'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),12,gen_random_uuid(),'admin-test','主一堂',null,null,due+interval '6 minutes');
  if r.outcome <> 'blocked' or r.revision <> 13 or r.enabled then raise exception 'A formal check-in must still prevent admin-test fallback'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),13,gen_random_uuid(),'formal','主二堂',report,null,due+interval '7 minutes');
  if r.outcome <> 'bound' or r.revision <> 14 then raise exception 'Correct formal target must recover'; end if;
  update public.service_check_ins set status = 'cancelled' where id = report;
  select * into r from background_reminder_private.get_binding_state_at(a,sa,ep,repeat('A',87),repeat('B',22),due+interval '8 minutes');
  if r.enabled or r.mode <> 'off' then raise exception 'Cancelled check-in must invalidate an acknowledged binding'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),14,gen_random_uuid(),'formal','主二堂',report,null,due+interval '8 minutes');
  if r.outcome <> 'blocked' or r.revision <> 15 then raise exception 'Cancelled check-in must not re-register'; end if;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),15,gen_random_uuid(),'off',null,null,null,due+interval '9 minutes');
  if r.outcome <> 'disabled' or r.revision <> 16 then raise exception 'OFF after cancellation must succeed'; end if;
  update public.service_check_ins set status = 'checked_in' where id = report;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),16,gen_random_uuid(),'formal','主二堂',report,null,'2030-01-06 12:45:00+08');
  if r.outcome <> 'blocked' or r.revision <> 17 then raise exception 'P0 must not extend formal service closing time'; end if;

  -- Real-clock rehearsal exercises the public RPC, its microsecond ordering,
  -- nullable expiry and existing manual-end authority, with no synthetic time.
  insert into public.user_roles(user_id,role) values(other_user,'coordinator') on conflict do nothing;
  insert into public.service_rehearsals(id,service_type,started_by,started_at)
    values(rehearsal,'主一堂',a,clock_timestamp()-interval '1 minute');
  insert into public.service_rehearsal_members(rehearsal_id,user_id,checked_in_at)
    values(rehearsal,other_user,clock_timestamp()-interval '30 seconds');
  set local role service_role;
  select * into r from public.sync_background_reminder_binding(other_user,so,rehearsal_ep,repeat('A',87),repeat('B',22),0,rehearsal_intent,'rehearsal',null,null,rehearsal);
  reset role;
  if r.outcome <> 'bound' or not r.enabled or r.mode <> 'rehearsal' or r.revision <> 1
    or r.rehearsal_id <> rehearsal or r.service_type <> '主一堂' or r.expires_at is not null
  then raise exception 'Rehearsal must acknowledge actual binding and retain manual end, without a new expiry'; end if;
  select d.opted_in_at into rehearsal_opt_in from service_rehearsal_private.devices d where d.endpoint = rehearsal_ep;
  select * into r from public.sync_background_reminder_binding(other_user,so,rehearsal_ep,repeat('A',87),repeat('B',22),0,rehearsal_intent,'rehearsal',null,null,rehearsal);
  if r.revision <> 1 or not r.enabled
    or (select d.opted_in_at from service_rehearsal_private.devices d where d.endpoint = rehearsal_ep) <> rehearsal_opt_in
  then raise exception 'Rehearsal refresh must preserve opt-in and revision'; end if;
  perform public.end_service_rehearsal(a,sa,rehearsal);
  select * into r from public.get_background_reminder_binding_state(other_user,so,rehearsal_ep,repeat('A',87),repeat('B',22));
  if r.enabled or r.outcome <> 'blocked' then raise exception 'Manual rehearsal end must invalidate server acknowledgement'; end if;
  select * into r from public.sync_background_reminder_binding(other_user,so,rehearsal_ep,repeat('A',87),repeat('B',22),1,gen_random_uuid(),'rehearsal',null,null,rehearsal);
  if r.enabled or r.outcome <> 'blocked' or r.revision <> 2 then raise exception 'Ended rehearsal must remain closed'; end if;

  update public.profiles set is_active = false where id = a;
  select * into r from background_reminder_private.get_binding_state_at(a,sa,ep,repeat('A',87),repeat('B',22),due);
  if r.outcome <> 'denied' or r.revision <> 0 then raise exception 'Inactive account state must be denied'; end if;
  update public.profiles set is_active = true where id = a;
  select v.revision into version_before from background_reminder_private.binding_versions v where v.endpoint = ep;
  delete from auth.sessions where id = sa;
  select * into r from background_reminder_private.sync_binding_at(a,sa,ep,repeat('A',87),repeat('B',22),version_before,gen_random_uuid(),'admin-test','主一堂',null,null,due);
  if r.outcome <> 'denied' or r.revision <> 0
    or (select v.revision from background_reminder_private.binding_versions v where v.endpoint = ep) <> version_before
  then raise exception 'Revoked session must neither disclose nor mutate a binding'; end if;
end;
$$;

rollback;
