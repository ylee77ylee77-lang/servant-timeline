-- No message content or credentials are stored in this table. Atomic daily cap
-- across all serverless instances; the fixed limit is intentionally conservative.
create table public.board_ai_daily (
  day date primary key,
  hits integer not null check (hits between 1 and 100)
);
alter table public.board_ai_daily enable row level security;
revoke all on public.board_ai_daily from public, anon, authenticated;
grant select, insert, update on public.board_ai_daily to service_role;

create function public.board_reserve_ai(p_actor uuid,p_action text,p_post uuid,p_parent uuid,p_text text,p_expected timestamptz)
returns text language plpgsql security invoker set search_path = '' as $$
declare b public.board_posts%rowtype; hits_now integer; utc_day date;
begin
  if not exists(select 1 from public.profiles where id=p_actor and is_active) then raise exception 'board_forbidden'; end if;
  if p_text is null or char_length(trim(p_text)) not between 1 and 500 or p_action is null or p_action not in ('create','edit') then raise exception 'board_invalid'; end if;
  if p_action='edit' then
    select * into b from public.board_posts where id=p_post and deleted_at is null;
    if not found then raise exception 'board_missing'; end if;
    if b.author_id<>p_actor then raise exception 'board_forbidden'; end if;
    if p_expected is null or b.updated_at<>p_expected then raise exception 'board_conflict'; end if;
    if b.original_body=p_text then return 'unchanged'; end if;
  elsif p_parent is not null and not exists(select 1 from public.board_posts where id=p_parent and parent_id is null and deleted_at is null and visibility<>'hidden') then
    raise exception 'board_missing';
  end if;
  -- Skip external processing on known profile names (minimum 2 characters).
  -- This is best effort, not comprehensive PII recognition.
  if exists(select 1 from public.profiles where char_length(trim(display_name))>=2 and
    position(lower(trim(display_name)) in lower(p_text))>0) then return 'private'; end if;
  -- Reserve before any network request; count failed requests as usage too.
  insert into public.board_rate_limits as r(user_id,bucket,window_start,hits)
  values(p_actor,'ai-free',clock_timestamp(),1)
  on conflict(user_id,bucket) do update set
    hits=case when r.window_start<clock_timestamp()-interval '1 minute' then 1 else least(r.hits+1,9) end,
    window_start=case when r.window_start<clock_timestamp()-interval '1 minute' then clock_timestamp() else r.window_start end
  returning hits into hits_now;
  if hits_now>8 then raise exception 'board_rate_limit'; end if;
  utc_day := (clock_timestamp() at time zone 'UTC')::date;
  insert into public.board_ai_daily as d(day,hits) values(utc_day,1)
  on conflict(day) do update set hits=d.hits+1 where d.hits<100
  returning hits into hits_now;
  if not found then return 'quota'; end if;
  return 'reserved';
end $$;
revoke all on function public.board_reserve_ai(uuid,text,uuid,uuid,text,timestamptz) from public,anon,authenticated;
grant execute on function public.board_reserve_ai(uuid,text,uuid,uuid,text,timestamptz) to service_role;
