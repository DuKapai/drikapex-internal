-- Apply after priced-tasks.sql. Review and back up the project first.
begin;

drop policy if exists priced_task_images_insert on storage.objects;
create policy priced_task_images_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'priced-task-images'
    and public.monthly_tasks_active()
    and (public.drikapex_is_owner() or split_part(name, '/', 1) = auth.uid()::text)
  );

create or replace function public.set_priced_task_image(
  p_id bigint, p_field text, p_image_path text, p_expected_image text
) returns void language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare item public.priced_tasks%rowtype;
begin
  if not public.monthly_tasks_active() then
    raise exception 'Only active members can upload images' using errcode = '42501';
  end if;
  if p_field is null or p_field not in ('description', 'result') then
    raise exception 'Invalid image field' using errcode = '22023';
  end if;
  if p_image_path is null or split_part(p_image_path, '/', 1) <> auth.uid()::text
    or not exists (select 1 from storage.objects
      where bucket_id = 'priced-task-images' and name = p_image_path) then
    raise exception 'Uploaded image not found' using errcode = '22023';
  end if;
  select * into item from public.priced_tasks where id = p_id and active for update;
  if not found then raise exception 'Task not found' using errcode = 'P0002'; end if;
  if (case when p_field = 'description' then item.description_image else item.result_image end)
    is distinct from p_expected_image then
    raise exception 'Task image changed; refresh before saving' using errcode = '40001';
  end if;
  update public.priced_tasks set
    description_image = case when p_field = 'description' then p_image_path else description_image end,
    result_image = case when p_field = 'result' then p_image_path else result_image end,
    updated_at = now()
  where id = p_id;
end;
$$;

revoke all on function public.set_priced_task_image(bigint, text, text, text) from public, anon;
grant execute on function public.set_priced_task_image(bigint, text, text, text) to authenticated;

commit;
