-- REVIEW / READ-ONLY DIAGNOSTICS ONLY. Safe before or after the P0 migration.
-- No claim/take/register/disable/queue RPC is executed. No endpoint, key,
-- token, email, phone number or individual session is returned.
begin read only;
set local statement_timeout = '10s';
set local lock_timeout = '2s';

select current_timestamp at time zone 'Asia/Taipei' as checked_at_taipei,
  current_setting('transaction_read_only') as read_only,
  to_regclass('background_reminder_private.binding_versions') is not null as p0_state_exists;

-- Database source/privilege fingerprints: compare with the review receipt.
select n.nspname as schema_name, p.proname as function_name,
  pg_get_function_identity_arguments(p.oid) as arguments,
  md5(p.prosrc) as body_md5, p.prosecdef as security_definer, p.proconfig as settings,
  has_function_privilege('anon', p.oid, 'execute') as anon_execute,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated_execute,
  has_function_privilege('service_role', p.oid, 'execute') as service_role_execute
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where (n.nspname = 'public' and p.proname in (
  'background_reminder_open_bindings', 'background_reminder_candidates',
  'register_background_reminder_device', 'register_admin_timeline_reminder_device',
  'register_rehearsal_reminder_device', 'disable_background_reminder_device',
  'disable_admin_timeline_reminder_device', 'disable_rehearsal_reminder_device',
  'take_background_task_reminder', 'take_admin_timeline_reminder',
  'get_background_reminder_binding_state', 'sync_background_reminder_binding'))
  or (n.nspname = 'background_reminder_private' and p.proname = 'admin_test_blocks')
order by n.nspname, p.proname;

-- Recent mode/service totals, without identifiers. Change the interval only
-- when investigating a different incident date; do not SELECT * on devices.
with device_modes as (
  select 'formal'::text as mode, w.service_type, w.service_date,
    d.enabled, d.updated_at, d.expires_at
  from public.background_reminder_devices d
  join public.worship_services w on w.id = d.service_id
  union all
  select 'admin-test', d.service_type, d.test_date, d.enabled, d.updated_at, d.expires_at
  from background_reminder_private.admin_test_devices d
  union all
  select 'rehearsal', r.service_type, (r.started_at at time zone 'Asia/Taipei')::date,
    d.enabled, d.updated_at, null::timestamptz
  from service_rehearsal_private.devices d
  join public.service_rehearsals r on r.id = d.rehearsal_id
)
select mode, service_type, service_date, enabled, count(*) as devices,
  max(updated_at) at time zone 'Asia/Taipei' as last_update_taipei,
  max(expires_at) at time zone 'Asia/Taipei' as latest_expiry_taipei
from device_modes
where service_date >= (current_timestamp at time zone 'Asia/Taipei')::date - 7
group by mode, service_type, service_date, enabled
order by service_date desc, mode, service_type, enabled;

-- RLS and direct access. The private revision table appears only after P0.
select n.nspname as schema_name, c.relname as table_name, c.relrowsecurity as rls_enabled,
  has_table_privilege('anon', c.oid, 'select') as anon_select,
  has_table_privilege('authenticated', c.oid, 'select') as authenticated_select,
  has_table_privilege('authenticated', c.oid, 'insert') as authenticated_insert
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r' and (
  (n.nspname = 'public' and c.relname in ('background_reminder_devices', 'background_task_reminder_deliveries'))
  or (n.nspname = 'background_reminder_private' and c.relname in ('binding_versions', 'admin_test_devices', 'admin_test_deliveries'))
  or (n.nspname = 'service_rehearsal_private' and c.relname in ('devices', 'deliveries')))
order by n.nspname, c.relname;

rollback;
