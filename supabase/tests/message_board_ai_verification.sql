begin;
do $$
declare
  a uuid:='a2c20000-0000-4000-8000-000000000001';
  b uuid:='a2c20000-0000-4000-8000-000000000002';
  inactive uuid:='a2c20000-0000-4000-8000-000000000003';
  post uuid; version timestamptz; d date := (clock_timestamp() at time zone 'UTC')::date;
begin
  insert into auth.users(id,email,raw_user_meta_data) values
    (a,'semantic-a@example.invalid','{}'),(b,'semantic-b@example.invalid','{}'),(inactive,'semantic-inactive@example.invalid','{}');
  update public.profiles set is_active=true where id in (a,b);
  update public.profiles set display_name='測試同工甲' where id=a;
  if has_table_privilege('authenticated','public.board_ai_daily','SELECT') or has_table_privilege('anon','public.board_ai_daily','INSERT') or has_function_privilege('authenticated','public.board_reserve_ai(uuid,text,uuid,uuid,text,timestamptz)','EXECUTE') then raise exception 'Quota exposed to browser'; end if;
  begin perform public.board_reserve_ai(inactive,'create',null,null,'測試內容',null); raise exception 'Inactive account permitted'; exception when raise_exception then if sqlerrm<>'board_forbidden' then raise; end if; end;
  if public.board_reserve_ai(a,'create',null,null,'測試同工甲今天辛苦了',null)<>'private' then raise exception 'Known name sent externally'; end if;
  if exists(select 1 from public.board_ai_daily where day=d) then raise exception 'Private content consumed quota'; end if;
  post:=public.board_mutate(a,'create',null,null,'測試原文','測試原文','visible','{}',null,null,null);
  select updated_at into version from public.board_posts where id=post;
  begin perform public.board_reserve_ai(b,'edit',post,null,'不允許的編輯',version); raise exception 'Unauthorized edit permitted'; exception when raise_exception then if sqlerrm<>'board_forbidden' then raise; end if; end;
  if public.board_reserve_ai(a,'edit',post,null,'測試原文',version)<>'unchanged' then raise exception 'Same text consumed quota'; end if;
  if public.board_reserve_ai(a,'create',null,null,'測試正常留言',null)<>'reserved' then raise exception 'Valid request denied'; end if;
  if (select hits from public.board_ai_daily where day=d)<>1 then raise exception 'Daily counter invalid'; end if;
  for i in 1..7 loop perform public.board_reserve_ai(a,'create',null,null,'測試正常留言',null); end loop;
  begin perform public.board_reserve_ai(a,'create',null,null,'測試正常留言',null); raise exception 'Rate limit bypassed'; exception when raise_exception then if sqlerrm<>'board_rate_limit' then raise; end if; end;
  update public.board_ai_daily set hits=99 where day=d;
  if public.board_reserve_ai(b,'create',null,null,'測試正常留言',null)<>'reserved' then raise exception 'Last quota slot denied'; end if;
  if public.board_reserve_ai(b,'create',null,null,'測試正常留言',null)<>'quota' then raise exception 'Daily quota bypassed'; end if;
  if (select hits from public.board_ai_daily where day=d)<>100 then raise exception 'Daily counter exceeded'; end if;
end $$;
rollback;
