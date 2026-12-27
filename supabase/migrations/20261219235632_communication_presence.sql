-- One server-only freshness marker per account. No activity history.
create table public.communication_presence (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  last_seen_at timestamptz not null
);

alter table public.communication_presence enable row level security;
revoke all on table public.communication_presence from public, anon, authenticated, service_role;
grant select, insert, update on table public.communication_presence to service_role;

comment on table public.communication_presence is
  'Server-only current communications presence marker; access through authorized communications API.';
