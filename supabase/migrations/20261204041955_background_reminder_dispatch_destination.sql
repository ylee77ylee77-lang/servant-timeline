-- Select the deployment's trusted dispatch destination from owner-managed Vault.
-- Existing scheduler and signing contract are unchanged; missing configuration fails closed.
create or replace function background_reminder_private.queue_due_dispatch_at(p_at timestamptz)
returns boolean
language plpgsql volatile security invoker
set search_path = pg_catalog
as $$
declare
  dispatch_secret text;
  dispatch_url text;
  authorization_header text;
begin
  if not background_reminder_private.should_dispatch(p_at) then return false; end if;
  -- Fail closed until extensions have been explicitly prepared.
  if to_regclass('vault.decrypted_secrets') is null
    or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then
    return false;
  end if;
  -- Explicit owner-managed destination; never default to the live website.
  -- Reject all other origins, paths, credentials, and query strings.
  select case when count(*) = 1 then min(s.decrypted_secret) end into dispatch_url
  from vault.decrypted_secrets s
  where s.name = 'background_reminder_dispatch_url';
  if dispatch_url is null or dispatch_url not in (
    'https://servant-timeline.vercel.app/api/background-reminders/dispatch',
    'https://servant-timeline-qa.vercel.app/api/background-reminders/dispatch'
  ) then return false; end if;

  select case when count(*) = 1 then min(s.decrypted_secret) end into dispatch_secret
  from vault.decrypted_secrets s
  where s.name = 'background_reminder_dispatch_secret';
  authorization_header := background_reminder_private.dispatch_authorization(dispatch_secret, p_at);
  if authorization_header is null then return false; end if;

  -- Only the approved environment's exact HTTPS endpoint is permitted.
  perform net.http_post(
    url := dispatch_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', authorization_header
    ),
    timeout_milliseconds := 60000
  );
  return true;
end;
$$;

revoke all on function background_reminder_private.queue_due_dispatch_at(timestamptz) from public, anon, authenticated, service_role;
