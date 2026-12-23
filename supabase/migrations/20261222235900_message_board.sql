-- Private, server-mediated message board. Raw text is never granted to browsers.
create table public.board_posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles(id) on delete cascade,
  parent_id uuid references public.board_posts(id) on delete cascade,
  original_body text not null check (char_length(original_body) <= 500),
  public_body text not null check (char_length(public_body) <= 1000),
  visibility text not null check (visibility in ('visible','masked','hidden')),
  reasons text[] not null default '{}',
  pending_review boolean not null default false,
  admin_hidden boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  check (visibility <> 'hidden' or public_body = ''),
  check (visibility <> 'visible' or public_body = original_body)
);
create index board_posts_parent_created_idx on public.board_posts(parent_id, created_at desc, id);
create index board_posts_review_idx on public.board_posts(updated_at desc) where pending_review and deleted_at is null;
create table public.board_likes (
  post_id uuid not null references public.board_posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  primary key(post_id,user_id)
);
create table public.board_reports (
  post_id uuid not null references public.board_posts(id) on delete cascade,
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reason text not null check (reason in ('inappropriate','privacy','harassment','other')),
  resolved_at timestamptz,
  primary key(post_id,reporter_id)
);
create table public.board_rate_limits (
  user_id uuid not null references public.profiles(id) on delete cascade,
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null,
  primary key(user_id,bucket)
);
create table public.board_review_events (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.board_posts(id) on delete cascade,
  moderator_id uuid references public.profiles(id) on delete set null,
  action text not null check (action in ('approve','hide')),
  created_at timestamptz not null default now()
);
alter table public.board_posts enable row level security;
alter table public.board_likes enable row level security;
alter table public.board_reports enable row level security;
alter table public.board_rate_limits enable row level security;
alter table public.board_review_events enable row level security;
revoke all on public.board_posts, public.board_likes, public.board_reports, public.board_rate_limits, public.board_review_events from public, anon, authenticated;
grant all on public.board_posts, public.board_likes, public.board_reports, public.board_rate_limits, public.board_review_events to service_role;

create function public.board_feed(p_actor uuid, p_parent uuid, p_offset integer, p_limit integer, p_public_only boolean)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb;
begin
  if not exists(select 1 from public.profiles where id=p_actor and is_active) then raise exception 'board_forbidden'; end if;
  if p_parent is not null and not exists(select 1 from public.board_posts where id=p_parent and parent_id is null and deleted_at is null and (visibility <> 'hidden' or author_id=p_actor)) then raise exception 'board_missing'; end if;
  select coalesce(jsonb_agg(item order by sort_key desc, id), '[]'::jsonb) into result
  from (
    select b.id, case when p_parent is null then extract(epoch from b.created_at) else -extract(epoch from b.created_at) end as sort_key,
      jsonb_build_object(
        'id', b.id, 'parentId', b.parent_id, 'author', coalesce(nullif(p.display_name,''),'同工'), 'avatarConfig',p.avatar_config,
        'body', case when b.author_id=p_actor and not p_public_only then b.original_body else b.public_body end,
        'own', b.author_id=p_actor and not p_public_only,
        'visibility', case when b.author_id=p_actor and not p_public_only then b.visibility else 'visible' end,
        'createdAt',b.created_at, 'updatedAt',b.updated_at,
        'likes',(select count(*) from public.board_likes l where l.post_id=b.id),
        'liked',exists(select 1 from public.board_likes l where l.post_id=b.id and l.user_id=p_actor),
        'replies',(select count(*) from public.board_posts r where r.parent_id=b.id and r.deleted_at is null and (r.visibility<>'hidden' or (r.author_id=p_actor and not p_public_only)))
      ) as item
    from public.board_posts b join public.profiles p on p.id=b.author_id
    where (b.parent_id is not distinct from p_parent or (p_parent is null and not p_public_only and b.author_id=p_actor and exists(select 1 from public.board_posts root where root.id=b.parent_id and (root.deleted_at is not null or root.visibility='hidden')))) and b.deleted_at is null
      and (b.visibility<>'hidden' or (b.author_id=p_actor and not p_public_only))
    order by sort_key desc, b.id
    offset greatest(0,least(p_offset,10000)) limit greatest(1,least(p_limit,51))
  ) feed_rows;
  return result;
end $$;

create function public.board_review_queue(p_actor uuid,p_offset integer,p_limit integer)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb;
begin
  if not exists(select 1 from public.profiles p join public.user_roles r on r.user_id=p.id where p.id=p_actor and p.is_active and r.role='admin') then raise exception 'board_forbidden'; end if;
  select coalesce(jsonb_agg(item order by updated_at desc,id),'[]'::jsonb) into result from (
    select b.id,b.updated_at,jsonb_build_object('id',b.id,'author',p.display_name,'body',b.original_body,'publicBody',b.public_body,'visibility',b.visibility,'reasons',b.reasons,'updatedAt',b.updated_at,'reports',(select count(*) from public.board_reports r where r.post_id=b.id and r.resolved_at is null)) item
    from public.board_posts b join public.profiles p on p.id=b.author_id
    where b.pending_review and b.deleted_at is null order by b.updated_at desc,b.id
    offset greatest(0,least(p_offset,10000)) limit greatest(1,least(p_limit,51))
  ) feed_rows;
  return result;
end $$;

create function public.board_mutate(p_actor uuid,p_action text,p_post uuid,p_parent uuid,p_original text,p_display text,p_visibility text,p_reasons text[],p_liked boolean,p_reason text,p_expected timestamptz)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare b public.board_posts%rowtype; hits_now integer; bucket_name text; result uuid; is_admin boolean;
begin
  if not exists(select 1 from public.profiles where id=p_actor and is_active) then raise exception 'board_forbidden'; end if;
  select exists(select 1 from public.user_roles where user_id=p_actor and role='admin') into is_admin;
  if p_action not in ('create','edit','delete','like','report','approve','hide') then raise exception 'board_invalid'; end if;
  if p_action in ('approve','hide') and not is_admin then raise exception 'board_forbidden'; end if;
  bucket_name := case when p_action in ('create','edit') then 'write' else 'action' end;
  insert into public.board_rate_limits as r (user_id,bucket,window_start,hits) values(p_actor,bucket_name,clock_timestamp(),1)
  on conflict(user_id,bucket) do update set
    hits=case when r.window_start<clock_timestamp()-interval '1 minute' then 1 else r.hits+1 end,
    window_start=case when r.window_start<clock_timestamp()-interval '1 minute' then clock_timestamp() else r.window_start end
  returning hits into hits_now;
  if hits_now > (case when bucket_name='write' then 8 else 40 end) then raise exception 'board_rate_limit'; end if;
  if p_action in ('create','edit') and (p_original is null or char_length(trim(p_original)) not between 1 and 500 or p_visibility is null or p_visibility not in ('visible','masked','hidden') or p_display is null) then raise exception 'board_invalid'; end if;
  if p_action='create' then
    if p_parent is not null then
      perform 1 from public.board_posts where id=p_parent and parent_id is null and deleted_at is null and visibility<>'hidden' for share;
      if not found then raise exception 'board_missing'; end if;
    end if;
    insert into public.board_posts(author_id,parent_id,original_body,public_body,visibility,reasons,pending_review)
    values(p_actor,p_parent,p_original,p_display,p_visibility,coalesce(p_reasons,'{}'),p_visibility<>'visible') returning id into result;
    return result;
  end if;
  select * into b from public.board_posts where id=p_post and deleted_at is null for update;
  if not found then raise exception 'board_missing'; end if;
  if p_action in ('edit','delete') and b.author_id<>p_actor then raise exception 'board_forbidden'; end if;
  if p_action in ('edit','approve','hide') and (p_expected is null or b.updated_at<>p_expected) then raise exception 'board_conflict'; end if;
  if p_action='edit' then
    update public.board_posts set original_body=p_original,public_body=case when b.admin_hidden then '' else p_display end,
      visibility=case when b.admin_hidden then 'hidden' else p_visibility end,reasons=coalesce(p_reasons,'{}'),
      pending_review=b.admin_hidden or p_visibility<>'visible' or exists(select 1 from public.board_reports where post_id=b.id and resolved_at is null),updated_at=clock_timestamp() where id=b.id;
  elsif p_action='delete' then
    update public.board_posts set original_body='',public_body='',visibility='hidden',pending_review=false,reasons='{}',deleted_at=clock_timestamp(),updated_at=clock_timestamp() where id=b.id;
  elsif p_action in ('like','report') then
    if b.visibility='hidden' then raise exception 'board_missing'; end if;
    if b.parent_id is not null and not exists(select 1 from public.board_posts where id=b.parent_id and deleted_at is null and visibility<>'hidden') then raise exception 'board_missing'; end if;
    if p_action='like' then
      if p_liked is null then raise exception 'board_invalid'; end if;
      if p_liked then insert into public.board_likes values(b.id,p_actor) on conflict do nothing;
      else delete from public.board_likes where post_id=b.id and user_id=p_actor; end if;
    else
      if b.author_id=p_actor or p_reason is null or p_reason not in ('inappropriate','privacy','harassment','other') then raise exception 'board_invalid'; end if;
      insert into public.board_reports(post_id,reporter_id,reason) values(b.id,p_actor,p_reason) on conflict do nothing;
      if found then update public.board_posts set pending_review=true,updated_at=clock_timestamp() where id=b.id; end if;
    end if;
  else
    if not b.pending_review then raise exception 'board_conflict'; end if;
    -- Personal information requires an author edit rather than restoration of raw text.
    if p_action='approve' and ('個人聯絡資訊'=any(b.reasons) or exists(select 1 from public.board_reports where post_id=b.id and reason='privacy' and resolved_at is null)) then raise exception 'board_privacy'; end if;
    update public.board_posts set public_body=case when p_action='approve' then original_body else '' end,
      visibility=case when p_action='approve' then 'visible' else 'hidden' end,
      admin_hidden=p_action='hide',pending_review=false,updated_at=clock_timestamp() where id=b.id;
    update public.board_reports set resolved_at=clock_timestamp() where post_id=b.id and resolved_at is null;
    insert into public.board_review_events(post_id,moderator_id,action) values(b.id,p_actor,p_action);
  end if;
  return b.id;
end $$;
revoke all on function public.board_feed(uuid,uuid,integer,integer,boolean),public.board_review_queue(uuid,integer,integer),public.board_mutate(uuid,text,uuid,uuid,text,text,text,text[],boolean,text,timestamptz) from public,anon,authenticated;
grant execute on function public.board_feed(uuid,uuid,integer,integer,boolean),public.board_review_queue(uuid,integer,integer),public.board_mutate(uuid,text,uuid,uuid,text,text,text,text[],boolean,text,timestamptz) to service_role;
