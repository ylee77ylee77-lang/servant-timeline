-- P0 candidate only. Generated locally by Supabase CLI; never applied remotely.
-- Explicit, server-confirmed device bindings. No jobs, extensions, secrets,
-- dispatch windows, check-ins, assignments or role policies are changed.

-- Fail before any write if the audited production definitions have drifted.
-- Body fingerprints were compared read-only with a498813b on 2026-12-15 Taipei.
do $$
begin
  if exists (
    select 1 from (values
    ('background_reminder_private.admin_test_blocks(text, date)', 'd32b0d816d35a7531a001ec9481c0372', 's'),
    ('public.background_reminder_candidates(timestamp with time zone)', 'ca204c2fdc1f8dbc307740d1a9c66d29', 's'),
    ('public.background_reminder_open_bindings(timestamp with time zone, uuid, uuid)', '1a25bcb7d314baae7f86cd7de22c90f9', 's'),
    ('public.disable_admin_timeline_reminder_device(uuid, text, timestamp with time zone)', '7c645ea692c268f11ef157e014e2a5fb', 'v'),
    ('public.disable_background_reminder_device(uuid, text, timestamp with time zone)', '892548780d650fc2bab53ad6f4c99825', 'v'),
    ('public.disable_rehearsal_reminder_device(uuid, text)', '59e1b54eb3a59267d487a0d99b1ffc40', 'v'),
    ('public.register_admin_timeline_reminder_device(uuid, uuid, text, text, text, text, timestamp with time zone)', '25c83b067a0b22eab737ec13e74d1520', 'v'),
    ('public.register_background_reminder_device(uuid, uuid, text, text, text, text, timestamp with time zone)', '716020a317b899d8ac27ff945ea3316b', 'v'),
    ('public.register_rehearsal_reminder_device(uuid, uuid, uuid, text, text, text)', '48585466f7e570f71fc7d4459199de55', 'v'),
    ('public.take_admin_timeline_reminder(uuid, timestamp with time zone)', 'a09b5ae3a3e8623acdd89216094b7c08', 'v'),
    ('public.take_background_task_reminder(uuid, timestamp with time zone)', '604c02a3cf127a016026450f7bdaf6e7', 'v')
    ) expected(signature, body_md5, volatility)
    left join pg_proc p on p.oid = to_regprocedure(expected.signature)
    where p.oid is null or md5(p.prosrc) <> expected.body_md5 or p.prosecdef
      or p.provolatile::text <> expected.volatility
      or p.proconfig is distinct from array['search_path=pg_catalog']::text[]
  ) then raise exception 'P0 reminder baseline differs; review current definitions before applying'; end if;
end;
$$;

-- The endpoint is already server-only. Store a one-way key fingerprint instead
-- of copying subscription keys into the revision ledger. A revision survives
-- OFF, failures and mode changes, so an older request cannot restore a binding.
create table background_reminder_private.binding_versions (
  endpoint text primary key check (background_reminder_private.valid_push_endpoint(endpoint)),
  user_id uuid not null references public.profiles(id) on delete cascade,
  key_fingerprint text not null check (key_fingerprint ~ '^[0-9a-f]{64}$'),
  revision bigint not null check (revision between 1 and 9007199254740991),
  intent_id uuid not null,
  request_session_id uuid not null,
  requested_mode text not null check (requested_mode in ('off','formal','admin-test','rehearsal')),
  requested_service_type text,
  requested_check_in_id uuid,
  requested_rehearsal_id uuid,
  mode text not null check (mode in ('off','formal','admin-test','rehearsal')),
  outcome text not null check (outcome in ('bound','disabled','blocked')),
  reason text not null,
  updated_at timestamptz not null
);
alter table background_reminder_private.binding_versions enable row level security;
revoke all on background_reminder_private.binding_versions from public, anon, authenticated;
grant select, insert, update, delete on background_reminder_private.binding_versions to service_role;

create function background_reminder_private.subscription_fingerprint(p_p256dh text, p_auth_secret text)
returns text language sql immutable strict security invoker set search_path = pg_catalog
as $$ select encode(sha256(convert_to(p_p256dh || ':' || p_auth_secret, 'UTF8')), 'hex'); $$;

create function background_reminder_private.lock_endpoint(p_endpoint text)
returns void language sql volatile strict security invoker set search_path = pg_catalog
as $$ select pg_advisory_xact_lock(hashtextextended('background-reminder:' || p_endpoint, 0)); $$;

-- Ownership is immutable across all three existing transports, including
-- disabled rows. Neither account changes nor changed keys may adopt an endpoint.
create function background_reminder_private.owns_endpoint(
  p_user_id uuid, p_endpoint text, p_p256dh text, p_auth_secret text
)
returns boolean language sql stable security invoker set search_path = pg_catalog
as $$
  select p_user_id is not null
    and not exists (
      select 1 from background_reminder_private.binding_versions v
      where v.endpoint = p_endpoint and (v.user_id <> p_user_id or v.key_fingerprint <>
        background_reminder_private.subscription_fingerprint(p_p256dh, p_auth_secret))
    )
    and not exists (
      select 1 from public.background_reminder_devices d where d.endpoint = p_endpoint
        and (d.user_id <> p_user_id or d.p256dh <> p_p256dh or d.auth_secret <> p_auth_secret)
    )
    and not exists (
      select 1 from background_reminder_private.admin_test_devices d where d.endpoint = p_endpoint
        and (d.user_id <> p_user_id or d.p256dh <> p_p256dh or d.auth_secret <> p_auth_secret)
    )
    and not exists (
      select 1 from service_rehearsal_private.devices d where d.endpoint = p_endpoint
        and (d.user_id <> p_user_id or d.p256dh <> p_p256dh or d.auth_secret <> p_auth_secret)
    );
$$;

revoke all on function background_reminder_private.subscription_fingerprint(text,text),
  background_reminder_private.lock_endpoint(text),
  background_reminder_private.owns_endpoint(uuid,text,text,text) from public, anon, authenticated;
grant execute on function background_reminder_private.subscription_fingerprint(text,text),
  background_reminder_private.lock_endpoint(text),
  background_reminder_private.owns_endpoint(uuid,text,text,text) to service_role;

-- Reuse the exact existing registration and take implementations. Moving them
-- into the already-private schema preserves their OIDs, ACLs, security-invoker
-- behavior and business rules. Public compatibility wrappers below add fencing.
alter function public.register_background_reminder_device(uuid,uuid,text,text,text,text,timestamptz)
  set schema background_reminder_private;
alter function public.register_admin_timeline_reminder_device(uuid,uuid,text,text,text,text,timestamptz)
  set schema background_reminder_private;
alter function public.register_rehearsal_reminder_device(uuid,uuid,uuid,text,text,text)
  set schema background_reminder_private;
alter function public.take_background_task_reminder(uuid,timestamptz) set schema background_reminder_private;
alter function public.take_admin_timeline_reminder(uuid,timestamptz) set schema background_reminder_private;

-- A legacy client continues working until this specific endpoint adopts the
-- versioned protocol. Afterwards it must refresh before re-enabling reminders.
-- Legacy OFF remains available and invalidates outstanding versioned requests.
create function public.register_background_reminder_device(
  p_user_id uuid, p_session_id uuid, p_service_type text, p_endpoint text,
  p_p256dh text, p_auth_secret text, p_at timestamptz default clock_timestamp()
)
returns table(device_id uuid, expires_at timestamptz)
language plpgsql volatile security invoker set search_path = pg_catalog
as $$
begin
  perform service_rehearsal_private.lock_participant(p_user_id);
  perform background_reminder_private.lock_endpoint(p_endpoint);
  if exists (select 1 from background_reminder_private.binding_versions v where v.endpoint = p_endpoint) then return; end if;
  return query select * from background_reminder_private.register_background_reminder_device(
    p_user_id, p_session_id, p_service_type, p_endpoint, p_p256dh, p_auth_secret, p_at);
end;
$$;

create function public.register_admin_timeline_reminder_device(
  p_user_id uuid, p_session_id uuid, p_service_type text, p_endpoint text,
  p_p256dh text, p_auth_secret text, p_at timestamptz default clock_timestamp()
)
returns table(device_id uuid, expires_at timestamptz)
language plpgsql volatile security invoker set search_path = pg_catalog
as $$
begin
  perform service_rehearsal_private.lock_participant(p_user_id);
  perform background_reminder_private.lock_endpoint(p_endpoint);
  if exists (select 1 from background_reminder_private.binding_versions v where v.endpoint = p_endpoint) then return; end if;
  return query select * from background_reminder_private.register_admin_timeline_reminder_device(
    p_user_id, p_session_id, p_service_type, p_endpoint, p_p256dh, p_auth_secret, p_at);
end;
$$;

create function public.register_rehearsal_reminder_device(
  p_user_id uuid, p_session_id uuid, p_rehearsal_id uuid, p_endpoint text,
  p_p256dh text, p_auth_secret text
)
returns table(device_id uuid)
language plpgsql volatile security invoker set search_path = pg_catalog
as $$
begin
  perform service_rehearsal_private.lock_participant(p_user_id);
  perform background_reminder_private.lock_endpoint(p_endpoint);
  if exists (select 1 from background_reminder_private.binding_versions v where v.endpoint = p_endpoint) then return; end if;
  return query select * from background_reminder_private.register_rehearsal_reminder_device(
    p_user_id, p_session_id, p_rehearsal_id, p_endpoint, p_p256dh, p_auth_secret);
end;
$$;

-- Mode-specific legacy cleanup must never disable a different, upgraded mode.
-- An already-OFF state still advances, fencing a registration in flight.
create function background_reminder_private.fence_legacy_disable(
  p_user_id uuid, p_endpoint text, p_mode text, p_at timestamptz
)
returns void language sql volatile security invoker set search_path = pg_catalog
as $$
  update background_reminder_private.binding_versions v
  set revision = v.revision + 1, intent_id = gen_random_uuid(),
      requested_mode = 'off', requested_service_type = null,
      requested_check_in_id = null, requested_rehearsal_id = null,
      mode = 'off', outcome = 'disabled', reason = 'legacy_disabled', updated_at = p_at
  where v.endpoint = p_endpoint and v.user_id = p_user_id and v.mode in ('off', p_mode)
    and v.updated_at <= p_at and v.revision < 9007199254740991;
$$;
revoke all on function background_reminder_private.fence_legacy_disable(uuid,text,text,timestamptz)
  from public, anon, authenticated;
grant execute on function background_reminder_private.fence_legacy_disable(uuid,text,text,timestamptz) to service_role;

create or replace function public.disable_background_reminder_device(
  p_user_id uuid, p_endpoint text, p_at timestamptz default null
)
returns boolean language plpgsql volatile security invoker set search_path = pg_catalog
as $$
declare v_changed boolean; v_now timestamptz;
begin
  perform service_rehearsal_private.lock_participant(p_user_id);
  perform background_reminder_private.lock_endpoint(p_endpoint);
  v_now := coalesce(p_at, clock_timestamp());
  update public.background_reminder_devices d set enabled = false, updated_at = v_now
    where d.user_id = p_user_id and d.endpoint = p_endpoint and d.updated_at <= v_now;
  v_changed := found;
  perform background_reminder_private.fence_legacy_disable(p_user_id, p_endpoint, 'formal', v_now);
  return v_changed;
end;
$$;

create or replace function public.disable_admin_timeline_reminder_device(
  p_user_id uuid, p_endpoint text, p_at timestamptz default null
)
returns boolean language plpgsql volatile security invoker set search_path = pg_catalog
as $$
declare v_changed boolean; v_now timestamptz;
begin
  perform service_rehearsal_private.lock_participant(p_user_id);
  perform background_reminder_private.lock_endpoint(p_endpoint);
  v_now := coalesce(p_at, clock_timestamp());
  update background_reminder_private.admin_test_devices d set enabled = false, updated_at = v_now
    where d.user_id = p_user_id and d.endpoint = p_endpoint and d.updated_at <= v_now;
  v_changed := found;
  perform background_reminder_private.fence_legacy_disable(p_user_id, p_endpoint, 'admin-test', v_now);
  return v_changed;
end;
$$;

create or replace function public.disable_rehearsal_reminder_device(p_user_id uuid, p_endpoint text)
returns boolean language plpgsql volatile security invoker set search_path = pg_catalog
as $$
declare v_changed boolean; v_now timestamptz;
begin
  perform service_rehearsal_private.lock_participant(p_user_id);
  perform background_reminder_private.lock_endpoint(p_endpoint);
  v_now := clock_timestamp();
  update service_rehearsal_private.devices d set enabled = false, updated_at = v_now
    where d.user_id = p_user_id and d.endpoint = p_endpoint and d.enabled;
  v_changed := found;
  perform background_reminder_private.fence_legacy_disable(p_user_id, p_endpoint, 'rehearsal', v_now);
  return v_changed;
end;
$$;

-- Serialize the final eligibility check with a switch/OFF. A take that has
-- already committed, or an HTTP push already in flight, cannot be recalled.
-- Default NULL deliberately selects the real clock AFTER acquiring locks.
-- Explicit test timestamps remain server-only, as in the original signatures.
create function public.take_background_task_reminder(p_delivery_id uuid, p_at timestamptz default null)
returns table(delivery_id uuid, endpoint text, p256dh text, auth_secret text,
  service_date date, service_type text, task_time text, scheduled_at timestamptz)
language plpgsql volatile security invoker set search_path = pg_catalog
as $$
declare v_user uuid; v_endpoint text;
begin
  select d.user_id, d.endpoint into v_user, v_endpoint
    from public.background_task_reminder_deliveries l
    join public.background_reminder_devices d on d.id = l.device_id
    where l.id = p_delivery_id and l.state = 'claimed';
  if not found then return; end if;
  perform service_rehearsal_private.lock_participant(v_user);
  perform background_reminder_private.lock_endpoint(v_endpoint);
  return query select * from background_reminder_private.take_background_task_reminder(
    p_delivery_id, coalesce(p_at, clock_timestamp()));
end;
$$;

create function public.take_admin_timeline_reminder(p_delivery_id uuid, p_at timestamptz default null)
returns table(delivery_id uuid, endpoint text, p256dh text, auth_secret text,
  service_date date, service_type text, task_time text, scheduled_at timestamptz)
language plpgsql volatile security invoker set search_path = pg_catalog
as $$
declare v_user uuid; v_endpoint text;
begin
  select d.user_id, d.endpoint into v_user, v_endpoint
    from background_reminder_private.admin_test_deliveries l
    join background_reminder_private.admin_test_devices d on d.id = l.device_id
    where l.id = p_delivery_id and l.state = 'claimed';
  if not found then return; end if;
  perform service_rehearsal_private.lock_participant(v_user);
  perform background_reminder_private.lock_endpoint(v_endpoint);
  return query select * from background_reminder_private.take_admin_timeline_reminder(
    p_delivery_id, coalesce(p_at, clock_timestamp()));
end;
$$;

revoke all on function public.register_background_reminder_device(uuid,uuid,text,text,text,text,timestamptz),
  public.register_admin_timeline_reminder_device(uuid,uuid,text,text,text,text,timestamptz),
  public.register_rehearsal_reminder_device(uuid,uuid,uuid,text,text,text),
  public.take_background_task_reminder(uuid,timestamptz), public.take_admin_timeline_reminder(uuid,timestamptz)
  from public, anon, authenticated;
grant execute on function public.register_background_reminder_device(uuid,uuid,text,text,text,text,timestamptz),
  public.register_admin_timeline_reminder_device(uuid,uuid,text,text,text,text,timestamptz),
  public.register_rehearsal_reminder_device(uuid,uuid,uuid,text,text,text),
  public.take_background_task_reminder(uuid,timestamptz), public.take_admin_timeline_reminder(uuid,timestamptz)
  to service_role;

-- Read acknowledgement from the actual device/check-in/session rows. A saved
-- revision alone is never evidence that an expired or revoked binding is live.
-- A legacy endpoint returns revision 0 (unconfirmed), without enrolling it.
create function background_reminder_private.get_binding_state_at(
  p_user_id uuid, p_session_id uuid, p_endpoint text, p_p256dh text, p_auth_secret text, p_at timestamptz
)
returns table(outcome text, revision bigint, intent_id uuid, enabled boolean, mode text,
  service_type text, service_date date, check_in_id uuid, rehearsal_id uuid,
  expires_at timestamptz, reason text)
language plpgsql stable security invoker set search_path = pg_catalog
as $$
declare v_state background_reminder_private.binding_versions%rowtype;
begin
  outcome := 'denied'; revision := 0; enabled := false; mode := 'off'; reason := 'not_allowed';
  if p_user_id is null or p_session_id is null or p_at is null
    or p_endpoint is null or not background_reminder_private.valid_push_endpoint(p_endpoint)
    or p_p256dh is null or p_p256dh !~ '^[A-Za-z0-9_-]{87}$'
    or p_auth_secret is null or p_auth_secret !~ '^[A-Za-z0-9_-]{22}$'
    or not background_reminder_private.session_is_live(p_user_id, p_session_id, p_at)
    or not exists(select 1 from public.profiles p where p.id = p_user_id and p.is_active)
    or not background_reminder_private.owns_endpoint(p_user_id, p_endpoint, p_p256dh, p_auth_secret)
  then return next; return; end if;

  select v.* into v_state from background_reminder_private.binding_versions v where v.endpoint = p_endpoint;
  if not found then
    outcome := 'disabled'; reason := 'not_bound'; return next; return;
  end if;
  revision := v_state.revision; intent_id := v_state.intent_id;
  outcome := v_state.outcome; reason := v_state.reason;

  if v_state.mode = 'formal' then
    select b.service_type, b.service_date, b.check_in_id, d.expires_at
      into service_type, service_date, check_in_id, expires_at
      from public.background_reminder_devices d
      join public.background_reminder_open_bindings(p_at, p_user_id, null) b
        on b.user_id = d.user_id and b.check_in_id = d.check_in_id
        and b.assignment_id = d.assignment_id and b.service_id = d.service_id
      where d.endpoint = p_endpoint and d.user_id = p_user_id and d.session_id = p_session_id
        and d.enabled and d.opted_in_at <= p_at and d.expires_at > p_at;
    if found then mode := 'formal'; end if;
  elsif v_state.mode = 'admin-test' then
    select d.service_type, d.test_date, d.expires_at into service_type, service_date, expires_at
      from background_reminder_private.admin_test_devices d
      where d.endpoint = p_endpoint and d.user_id = p_user_id and d.session_id = p_session_id
        and d.enabled and d.opted_in_at <= p_at and d.expires_at > p_at
        and d.test_date = (p_at at time zone 'Asia/Taipei')::date
        and background_reminder_private.admin_test_allowed(p_user_id, p_session_id, p_at);
    if found then mode := 'admin-test'; end if;
  elsif v_state.mode = 'rehearsal' then
    select r.service_type, (r.started_at at time zone 'Asia/Taipei')::date, d.rehearsal_id
      into service_type, service_date, rehearsal_id
      from service_rehearsal_private.devices d
      join public.service_rehearsals r on r.id = d.rehearsal_id
      where d.endpoint = p_endpoint and d.user_id = p_user_id and d.session_id = p_session_id
        and d.enabled and d.opted_in_at <= p_at
        and service_rehearsal_private.push_allowed(d.rehearsal_id, p_user_id, p_session_id, d.checked_in_at, p_at);
    if found then mode := 'rehearsal'; end if;
  end if;

  enabled := mode <> 'off';
  if enabled then outcome := 'bound'; reason := 'bound';
  elsif v_state.mode <> 'off' then outcome := 'blocked'; reason := 'binding_unavailable';
  end if;
  return next;
end;
$$;

create function public.get_background_reminder_binding_state(
  p_user_id uuid, p_session_id uuid, p_endpoint text, p_p256dh text, p_auth_secret text
)
returns table(outcome text, revision bigint, intent_id uuid, enabled boolean, mode text,
  service_type text, service_date date, check_in_id uuid, rehearsal_id uuid,
  expires_at timestamptz, reason text)
language sql stable security invoker set search_path = pg_catalog
as $$
  select * from background_reminder_private.get_binding_state_at(
    p_user_id, p_session_id, p_endpoint, p_p256dh, p_auth_secret, clock_timestamp());
$$;

create function background_reminder_private.disable_owned_devices(
  p_user_id uuid, p_endpoint text, p_at timestamptz
)
returns void language sql volatile security invoker set search_path = pg_catalog
as $$
  update public.background_reminder_devices d set enabled = false, updated_at = p_at
    where d.user_id = p_user_id and d.endpoint = p_endpoint and d.enabled;
  update background_reminder_private.admin_test_devices d set enabled = false, updated_at = p_at
    where d.user_id = p_user_id and d.endpoint = p_endpoint and d.enabled;
  update service_rehearsal_private.devices d set enabled = false, updated_at = p_at
    where d.user_id = p_user_id and d.endpoint = p_endpoint and d.enabled;
$$;
revoke all on function background_reminder_private.disable_owned_devices(uuid,text,timestamptz)
  from public, anon, authenticated;
grant execute on function background_reminder_private.disable_owned_devices(uuid,text,timestamptz) to service_role;

-- Private time-injectable core exists only for deterministic disposable tests.
-- The public RPC always supplies NULL, choosing server time after both locks.
create function background_reminder_private.sync_binding_at(
  p_user_id uuid, p_session_id uuid, p_endpoint text, p_p256dh text, p_auth_secret text,
  p_expected_revision bigint, p_intent_id uuid, p_mode text, p_service_type text,
  p_expected_check_in_id uuid, p_rehearsal_id uuid, p_at timestamptz
)
returns table(outcome text, revision bigint, intent_id uuid, enabled boolean, mode text,
  service_type text, service_date date, check_in_id uuid, rehearsal_id uuid,
  expires_at timestamptz, reason text)
language plpgsql volatile security invoker set search_path = pg_catalog
as $$
declare
  v_state background_reminder_private.binding_versions%rowtype;
  v_before record;
  v_now timestamptz;
  v_device uuid;
  v_check_in uuid;
  v_revision bigint;
  v_mode text := 'off';
  v_outcome text := 'disabled';
  v_reason text := 'disabled';
begin
  -- Reject malformed targets without touching another binding. The API also
  -- validates this discriminated target; the database is independently strict.
  if p_user_id is null or p_session_id is null or p_intent_id is null
    or p_expected_revision is null or p_expected_revision < 0 or p_expected_revision >= 9007199254740991
    or p_endpoint is null or not background_reminder_private.valid_push_endpoint(p_endpoint)
    or p_p256dh is null or p_p256dh !~ '^[A-Za-z0-9_-]{87}$'
    or p_auth_secret is null or p_auth_secret !~ '^[A-Za-z0-9_-]{22}$'
    or p_mode is null or p_mode not in ('off','formal','admin-test','rehearsal')
    or (p_mode = 'off' and (p_service_type is not null or p_expected_check_in_id is not null or p_rehearsal_id is not null))
    or (p_mode = 'formal' and (p_service_type is null or p_service_type not in ('六晚崇','主一堂','主二堂')
      or p_expected_check_in_id is null or p_rehearsal_id is not null))
    or (p_mode = 'admin-test' and (p_service_type is null or p_service_type not in ('六晚崇','主一堂','主二堂')
      or p_expected_check_in_id is not null or p_rehearsal_id is not null))
    or (p_mode = 'rehearsal' and (p_rehearsal_id is null or p_service_type is not null or p_expected_check_in_id is not null))
  then
    return query select 'denied'::text, 0::bigint, null::uuid, false, 'off'::text,
      null::text, null::date, null::uuid, null::uuid, null::timestamptz, 'not_allowed'::text;
    return;
  end if;

  -- Same lock order as rehearsal reporting/take; a formal report remains
  -- authoritative. No formal check-in row is locked by this path.
  perform service_rehearsal_private.lock_participant(p_user_id);
  perform background_reminder_private.lock_endpoint(p_endpoint);
  v_now := coalesce(p_at, clock_timestamp());
  select * into v_before from background_reminder_private.get_binding_state_at(
    p_user_id, p_session_id, p_endpoint, p_p256dh, p_auth_secret, v_now);
  if v_before.outcome = 'denied' then return query select v_before.outcome, v_before.revision, v_before.intent_id, v_before.enabled,
        v_before.mode, v_before.service_type, v_before.service_date, v_before.check_in_id,
        v_before.rehearsal_id, v_before.expires_at, v_before.reason; return; end if;

  select v.* into v_state from background_reminder_private.binding_versions v where v.endpoint = p_endpoint;
  v_revision := coalesce(v_state.revision, 0);
  if v_state.intent_id = p_intent_id then
    if v_state.request_session_id = p_session_id and v_state.requested_mode = p_mode
      and v_state.requested_service_type is not distinct from p_service_type
      and v_state.requested_check_in_id is not distinct from p_expected_check_in_id
      and v_state.requested_rehearsal_id is not distinct from p_rehearsal_id then
      if v_before.outcome = 'blocked' and v_state.mode <> 'off' then
        -- An idempotent retry can observe newly lost eligibility (for example a
        -- formal check-in suppressing an admin binding). Persist OFF before
        -- acknowledging blocked, otherwise that old binding could revive later.
        perform background_reminder_private.disable_owned_devices(p_user_id, p_endpoint, v_now);
        update background_reminder_private.binding_versions v
          set revision = v.revision + 1, mode = 'off', outcome = 'blocked',
              reason = 'binding_unavailable', updated_at = v_now
          where v.endpoint = p_endpoint;
        return query select * from background_reminder_private.get_binding_state_at(
          p_user_id, p_session_id, p_endpoint, p_p256dh, p_auth_secret, coalesce(p_at, clock_timestamp()));
        return;
      end if;
      -- A lost-response retry must not renew opt-in or undo a later revocation.
      return query select v_before.outcome, v_before.revision, v_before.intent_id, v_before.enabled,
        v_before.mode, v_before.service_type, v_before.service_date, v_before.check_in_id,
        v_before.rehearsal_id, v_before.expires_at, v_before.reason; return;
    end if;
    return query select 'denied'::text, 0::bigint, null::uuid, false, 'off'::text,
      null::text, null::date, null::uuid, null::uuid, null::timestamptz, 'not_allowed'::text;
    return;
  end if;
  if p_expected_revision <> v_revision or v_revision >= 9007199254740991 then
    return query select 'conflict'::text, v_before.revision, v_before.intent_id, v_before.enabled,
      v_before.mode, v_before.service_type, v_before.service_date, v_before.check_in_id,
      v_before.rehearsal_id, v_before.expires_at, 'revision_conflict'::text;
    return;
  end if;

  -- Clear competing transports in the SAME transaction, retaining the chosen
  -- same-target row so its opt-in time and expiry remain idempotent.
  if p_mode <> 'formal' then
    update public.background_reminder_devices d set enabled = false, updated_at = v_now
      where d.user_id = p_user_id and d.endpoint = p_endpoint and d.enabled;
  end if;
  if p_mode <> 'admin-test' then
    update background_reminder_private.admin_test_devices d set enabled = false, updated_at = v_now
      where d.user_id = p_user_id and d.endpoint = p_endpoint and d.enabled;
  end if;
  if p_mode <> 'rehearsal' then
    update service_rehearsal_private.devices d set enabled = false, updated_at = v_now
      where d.user_id = p_user_id and d.endpoint = p_endpoint and d.enabled;
  end if;

  if p_mode = 'formal' then
    select b.check_in_id into v_check_in from public.background_reminder_open_bindings(v_now, p_user_id, null) b
      where b.service_type = p_service_type;
    if v_check_in is distinct from p_expected_check_in_id then
      v_reason := 'check_in_mismatch';
    else
      select r.device_id into v_device from background_reminder_private.register_background_reminder_device(
        p_user_id, p_session_id, p_service_type, p_endpoint, p_p256dh, p_auth_secret, v_now) r;
      v_reason := 'target_unavailable';
    end if;
  elsif p_mode = 'admin-test' then
    select r.device_id into v_device from background_reminder_private.register_admin_timeline_reminder_device(
      p_user_id, p_session_id, p_service_type, p_endpoint, p_p256dh, p_auth_secret, v_now) r;
    v_reason := 'target_unavailable';
  elsif p_mode = 'rehearsal' then
    -- Convert only the existing, expected eligibility exceptions to a blocked
    -- acknowledgement. Unexpected database errors still abort the transaction.
    begin
      select r.device_id into v_device from background_reminder_private.register_rehearsal_reminder_device(
        p_user_id, p_session_id, p_rehearsal_id, p_endpoint, p_p256dh, p_auth_secret) r;
    exception when insufficient_privilege or invalid_parameter_value or object_not_in_prerequisite_state then
      v_device := null;
    end;
    v_reason := 'target_unavailable';
  end if;

  if p_mode <> 'off' and v_device is not null then
    v_mode := p_mode; v_outcome := 'bound'; v_reason := 'bound';
  elsif p_mode <> 'off' then
    -- Failure to bind a newly selected service must not leave the old service
    -- active. Commit this disabled revision; do not raise and roll it back.
    v_outcome := 'blocked';
    perform background_reminder_private.disable_owned_devices(p_user_id, p_endpoint, v_now);
  end if;

  insert into background_reminder_private.binding_versions as v
    (endpoint, user_id, key_fingerprint, revision, intent_id, request_session_id,
     requested_mode, requested_service_type, requested_check_in_id, requested_rehearsal_id,
     mode, outcome, reason, updated_at)
  values (p_endpoint, p_user_id, background_reminder_private.subscription_fingerprint(p_p256dh, p_auth_secret),
    v_revision + 1, p_intent_id, p_session_id, p_mode, p_service_type, p_expected_check_in_id, p_rehearsal_id,
    v_mode, v_outcome, v_reason, v_now)
  on conflict (endpoint) do update set
    revision = excluded.revision, intent_id = excluded.intent_id, request_session_id = excluded.request_session_id,
    requested_mode = excluded.requested_mode, requested_service_type = excluded.requested_service_type,
    requested_check_in_id = excluded.requested_check_in_id, requested_rehearsal_id = excluded.requested_rehearsal_id,
    mode = excluded.mode, outcome = excluded.outcome, reason = excluded.reason, updated_at = excluded.updated_at;

  select * into v_before from background_reminder_private.get_binding_state_at(
    p_user_id, p_session_id, p_endpoint, p_p256dh, p_auth_secret, coalesce(p_at, clock_timestamp()));
  if v_before.outcome = 'blocked' and v_mode <> 'off' then
    -- Eligibility can also change between registration and acknowledgement.
    -- Every blocked sync response means durable OFF, not temporary suppression.
    perform background_reminder_private.disable_owned_devices(p_user_id, p_endpoint, coalesce(p_at, clock_timestamp()));
    update background_reminder_private.binding_versions v
      set mode = 'off', outcome = 'blocked', reason = 'binding_unavailable'
      where v.endpoint = p_endpoint;
    select * into v_before from background_reminder_private.get_binding_state_at(
      p_user_id, p_session_id, p_endpoint, p_p256dh, p_auth_secret, coalesce(p_at, clock_timestamp()));
  end if;
  return query select v_before.outcome, v_before.revision, v_before.intent_id, v_before.enabled,
    v_before.mode, v_before.service_type, v_before.service_date, v_before.check_in_id,
    v_before.rehearsal_id, v_before.expires_at, v_before.reason;
end;
$$;

create function public.sync_background_reminder_binding(
  p_user_id uuid, p_session_id uuid, p_endpoint text, p_p256dh text, p_auth_secret text,
  p_expected_revision bigint, p_intent_id uuid, p_mode text,
  p_service_type text default null, p_expected_check_in_id uuid default null, p_rehearsal_id uuid default null
)
returns table(outcome text, revision bigint, intent_id uuid, enabled boolean, mode text,
  service_type text, service_date date, check_in_id uuid, rehearsal_id uuid,
  expires_at timestamptz, reason text)
language sql volatile security invoker set search_path = pg_catalog
as $$
  select * from background_reminder_private.sync_binding_at(
    p_user_id, p_session_id, p_endpoint, p_p256dh, p_auth_secret,
    p_expected_revision, p_intent_id, p_mode, p_service_type, p_expected_check_in_id, p_rehearsal_id, null);
$$;

revoke all on function background_reminder_private.get_binding_state_at(uuid,uuid,text,text,text,timestamptz),
  background_reminder_private.sync_binding_at(uuid,uuid,text,text,text,bigint,uuid,text,text,uuid,uuid,timestamptz),
  public.get_background_reminder_binding_state(uuid,uuid,text,text,text),
  public.sync_background_reminder_binding(uuid,uuid,text,text,text,bigint,uuid,text,text,uuid,uuid)
  from public, anon, authenticated;
grant execute on function background_reminder_private.get_binding_state_at(uuid,uuid,text,text,text,timestamptz),
  background_reminder_private.sync_binding_at(uuid,uuid,text,text,text,bigint,uuid,text,text,uuid,uuid,timestamptz),
  public.get_background_reminder_binding_state(uuid,uuid,text,text,text),
  public.sync_background_reminder_binding(uuid,uuid,text,text,text,bigint,uuid,text,text,uuid,uuid)
  to service_role;

-- First/single task blocks are eligible, subject to the ORIGINAL check-in,
-- consent, scope, same-minute deduplication and inclusive 20-second window.
-- No pre-consent catch-up and no widening of formal service closing times.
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
  )
  select b.device_id, b.user_id, b.check_in_id, b.assignment_id, b.service_id,
    b.timeline_node_id, b.scheduled_at, b.service_date, b.service_type,
    to_char(b.scheduled_at at time zone 'Asia/Taipei', 'HH24:MI') as task_time
  from distinct_blocks b
  where b.scheduled_at >= greatest(b.checked_in_at, b.opted_in_at)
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
 ) b where b.scheduled_at is not null order by b.scheduled_at;
$$;

-- Refresh only PostgREST's RPC schema after transaction commit. This does not
-- enqueue a task reminder or contact a push provider.
notify pgrst, 'reload schema';
