begin;
do $$
declare
  a uuid:='a2c10000-0000-4000-8000-000000000001';
  b uuid:='a2c10000-0000-4000-8000-000000000002';
  m uuid:='a2c10000-0000-4000-8000-000000000003';
  inactive uuid:='a2c10000-0000-4000-8000-000000000004';
  masked uuid; hidden uuid; reply uuid; version timestamptz; rows_json jsonb;
begin
  insert into auth.users(id,email,raw_user_meta_data) values
    (a,'board-a@example.invalid','{}'),(b,'board-b@example.invalid','{}'),(m,'board-m@example.invalid','{}'),(inactive,'board-inactive@example.invalid','{}');
  update public.profiles set is_active=true where id in (a,b,m);
  insert into public.user_roles(user_id,role) values(m,'admin') on conflict do nothing;
  if has_table_privilege('anon','public.board_posts','SELECT') or has_table_privilege('authenticated','public.board_posts','SELECT') or
    has_table_privilege('authenticated','public.board_posts','INSERT') or
    has_function_privilege('authenticated','public.board_feed(uuid,uuid,integer,integer,boolean)','EXECUTE') or
    has_function_privilege('authenticated','public.board_review_queue(uuid,integer,integer)','EXECUTE') or
    has_function_privilege('authenticated','public.board_mutate(uuid,text,uuid,uuid,text,text,text,text[],boolean,text,timestamptz)','EXECUTE') then
    raise exception 'Browser must not have direct board access';
  end if;
  masked:=public.board_mutate(a,'create',null,null,'original-only','filtered','masked',array['不當用語'],null,null,null);
  hidden:=public.board_mutate(a,'create',null,null,'hidden-original','','hidden',array['嚴重不當'],null,null,null);
  reply:=public.board_mutate(b,'create',null,masked,'reply','reply','visible','{}',null,null,null);
  rows_json:=public.board_feed(a,null,0,20,false);
  if jsonb_array_length(rows_json)<>2 or rows_json::text not like '%original-only%' or rows_json::text not like '%hidden-original%' then raise exception 'Author must see both own originals'; end if;
  rows_json:=public.board_feed(b,null,0,20,false);
  if jsonb_array_length(rows_json)<>1 or rows_json::text not like '%filtered%' or rows_json::text like '%original-only%' or rows_json::text like '%hidden-original%' then raise exception 'Original leaked to another user'; end if;
  rows_json:=public.board_feed(m,null,0,20,false);
  if rows_json::text like '%original-only%' or rows_json::text like '%hidden-original%' then raise exception 'Original leaked to admin regular feed'; end if;
  rows_json:=public.board_feed(a,null,0,20,true);
  if jsonb_array_length(rows_json)<>1 or rows_json::text like '%original-only%' or rows_json::text like '%hidden-original%' then raise exception 'Original leaked to summary'; end if;
  if jsonb_array_length(public.board_feed(a,masked,0,20,false))<>1 then raise exception 'Reply missing'; end if;
  begin perform public.board_feed(b,hidden,0,20,false); raise exception 'Hidden thread accessible'; exception when raise_exception then if sqlerrm<>'board_missing' then raise; end if; end;
  begin perform public.board_review_queue(b,0,20); raise exception 'Nonadmin review accessible'; exception when raise_exception then if sqlerrm<>'board_forbidden' then raise; end if; end;
  begin perform public.board_feed(inactive,null,0,20,false); raise exception 'Inactive account accessible'; exception when raise_exception then if sqlerrm<>'board_forbidden' then raise; end if; end;
  if public.board_review_queue(m,0,20)::text not like '%hidden-original%' then raise exception 'Admin queue missing raw original'; end if;
  begin perform public.board_mutate(b,'delete',masked,null,null,null,null,'{}',null,null,null); raise exception 'Unauthorized deletion'; exception when raise_exception then if sqlerrm<>'board_forbidden' then raise; end if; end;
  perform public.board_mutate(b,'like',masked,null,null,null,null,'{}',true,null,null);
  perform public.board_mutate(b,'like',masked,null,null,null,null,'{}',true,null,null);
  if (select count(*) from public.board_likes where post_id=masked)<>1 then raise exception 'Like not idempotent'; end if;
  perform public.board_mutate(b,'report',masked,null,null,null,null,'{}',null,'privacy',null);
  select updated_at into version from public.board_posts where id=masked;
  begin perform public.board_mutate(m,'approve',masked,null,null,null,null,'{}',null,null,version); raise exception 'Privacy report published raw'; exception when raise_exception then if sqlerrm<>'board_privacy' then raise; end if; end;
  perform public.board_mutate(m,'hide',masked,null,null,null,null,'{}',null,null,version);
  if public.board_feed(b,null,0,20,false)::text like '%original-only%' or public.board_feed(b,null,0,20,false)::text like '%filtered%' then raise exception 'Hidden root leaked'; end if;
  if public.board_feed(b,null,0,20,false)::text not like '%reply%' then raise exception 'Own reply lost with hidden parent'; end if;
  select updated_at into version from public.board_posts where id=masked;
  perform public.board_mutate(a,'edit',masked,null,'updated','updated','visible','{}',null,null,version);
  if public.board_feed(b,null,0,20,false) @> '[{"body":"updated"}]'::jsonb then raise exception 'Author bypassed admin hide'; end if;
  perform public.board_mutate(a,'delete',hidden,null,null,null,null,'{}',null,null,null);
  if exists(select 1 from public.board_posts where id=hidden and original_body<>'') then raise exception 'Deleted original retained'; end if;
end $$;
rollback;
