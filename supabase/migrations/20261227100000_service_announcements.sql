-- Worship-service notices; same role boundary as training library.
create table public.service_announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 80),
  body text not null check (char_length(btrim(body)) between 1 and 1500),
  important boolean not null default false,
  archived boolean not null default false,
  expires_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index service_announcements_feed_idx on public.service_announcements(archived,important desc,updated_at desc);
alter table public.service_announcements enable row level security;
revoke all on public.service_announcements from public, anon, authenticated;
grant select, insert, update on public.service_announcements to authenticated;
create policy service_announcements_read on public.service_announcements for select to authenticated using (
  (select app_private.has_role('admin')) or
  (not archived and (expires_on is null or expires_on >= (now() at time zone 'Asia/Taipei')::date)
   and (select app_private.has_role('coordinator')))
);
create policy service_announcements_insert on public.service_announcements for insert to authenticated
  with check ((select app_private.has_role('admin')));
create policy service_announcements_update on public.service_announcements for update to authenticated
  using ((select app_private.has_role('admin'))) with check ((select app_private.has_role('admin')));
create function public.touch_service_announcement() returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  new.id := old.id;
  new.created_at := old.created_at;
  new.updated_at := clock_timestamp();
  return new;
end $$;
revoke all on function public.touch_service_announcement() from public,anon,authenticated;
create trigger service_announcements_updated before update on public.service_announcements for each row execute function public.touch_service_announcement();
