-- Manage named folders without moving file objects or losing existing versions.
-- Rollback: revert UI only; retain catalog and FK to preserve folder names.
begin;
create table public.training_folders (
  name text primary key check (name = btrim(name) and char_length(name) between 1 and 60),
  sort_order integer not null default 1000
);
insert into public.training_folders(name,sort_order) values
  ('總招訓練',10),('服事流程',20),('崇拜須知',30),('聖餐服事',40),
  ('緊急應變',50),('參考資料',60),('未分類',999);
-- The old virtual folder labels are not real folders. Preserve any such files at root.
update public.training_materials set category = case
  when btrim(category) in ('全部檔案','重要資料') then '未分類'
  else btrim(category) end
where category <> btrim(category) or btrim(category) in ('全部檔案','重要資料');
insert into public.training_folders(name)
  select distinct category from public.training_materials on conflict(name) do nothing;
alter table public.training_materials add constraint training_materials_category_fk
  foreign key(category) references public.training_folders(name) on update cascade on delete restrict;
create index training_materials_category_idx on public.training_materials(category);

alter table public.training_folders enable row level security;
revoke all on public.training_folders from public, anon, authenticated;
grant select, insert(name), update(name) on public.training_folders to authenticated;
create policy training_folders_read on public.training_folders for select to authenticated using (
  (select app_private.has_role('admin'))
  or (name <> '未分類' and (select app_private.has_role('coordinator'))
      and exists (select 1 from public.training_materials m
        where m.category = training_folders.name and not m.archived
        and exists (select 1 from public.training_material_versions v where v.material_id = m.id)))
);
create policy training_folders_admin_insert on public.training_folders for insert to authenticated
  with check ((select app_private.has_role('admin')) and name not in ('未分類','全部檔案','重要資料'));
create policy training_folders_admin_update on public.training_folders for update to authenticated
  using ((select app_private.has_role('admin')) and name <> '未分類')
  with check ((select app_private.has_role('admin')) and name not in ('未分類','全部檔案','重要資料'));
commit;
