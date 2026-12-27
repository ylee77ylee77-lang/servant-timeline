-- Presence is server-only, including read access.
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.communication_presence'::regclass) then
    raise exception 'communication_presence must enable RLS';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'communication_presence') then
    raise exception 'communication_presence must not have direct RLS policies';
  end if;
  if has_table_privilege('anon', 'public.communication_presence', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated', 'public.communication_presence', 'SELECT,INSERT,UPDATE,DELETE') then
    raise exception 'communication_presence must not grant direct client access';
  end if;
  if not has_table_privilege('service_role', 'public.communication_presence', 'SELECT')
    or not has_table_privilege('service_role', 'public.communication_presence', 'INSERT')
    or not has_table_privilege('service_role', 'public.communication_presence', 'UPDATE')
    or has_table_privilege('service_role', 'public.communication_presence', 'DELETE') then
    raise exception 'unexpected service role presence grants';
  end if;
end;
$$;
