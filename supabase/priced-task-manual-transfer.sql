-- Apply after priced-tasks.sql (any later priced-task migration order is fine).
-- Monthly tasks in MINECRAFT/PIKAMC no longer enter pricing automatically; the
-- owner transfers a task explicitly. Existing priced records are left untouched.
begin;

alter table public.priced_tasks add column if not exists transferred_at timestamptz;
-- Only explicit owner transfers appear in "Theo Công việc tháng"; older
-- automatically linked Minecraft records stay in the database but are hidden.

create or replace function public.priced_task_auto_link()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'UPDATE' then
    update public.priced_tasks set title = new.title,
      task_created_at = case when new.work_date is distinct from old.work_date
        then new.work_date::timestamp at time zone 'Asia/Ho_Chi_Minh'
        else task_created_at end,
      updated_at = now()
    where monthly_task_id = new.id and active
      and (new.title is distinct from old.title or new.work_date is distinct from old.work_date);
  end if;
  return new;
end;
$$;

create or replace function public.set_monthly_task_priced(p_task_id bigint, p_enabled boolean)
returns void language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare task public.monthly_tasks%rowtype; item public.priced_tasks%rowtype; priced_id bigint;
begin
  if not public.monthly_tasks_active() or not public.drikapex_is_owner() then
    raise exception 'Only the owner can manage tasks' using errcode = '42501';
  end if;
  if p_enabled is null then raise exception 'Invalid selection' using errcode = '22023'; end if;
  select * into task from public.monthly_tasks where id = p_task_id for update;
  if not found then raise exception 'Monthly task not found' using errcode = 'P0002'; end if;
  perform public.monthly_task_assert_unlocked(task.report_month);
  select * into item from public.priced_tasks where monthly_task_id = p_task_id for update;
  priced_id := item.id;
  if p_enabled then
    if priced_id is null then
      insert into public.priced_tasks(monthly_task_id, title, task_created_at, transferred_at)
      values (task.id, task.title, task.work_date::timestamp at time zone 'Asia/Ho_Chi_Minh', now())
      returning id into priced_id;
      insert into public.priced_task_assignees(task_id, user_id, received_at)
      select priced_id, a.user_id, a.assigned_at from public.monthly_task_assignees a
      where a.task_id = p_task_id;
    else
      update public.priced_tasks set active = true, title = task.title, transferred_at = now(),
        task_created_at = task.work_date::timestamp at time zone 'Asia/Ho_Chi_Minh',
        updated_at = now() where id = priced_id;
      delete from public.priced_task_assignees where task_id = priced_id
        and not exists (select 1 from public.monthly_task_assignees a
          where a.task_id = p_task_id and a.user_id = priced_task_assignees.user_id);
      insert into public.priced_task_assignees(task_id, user_id, received_at)
      select priced_id, a.user_id, a.assigned_at from public.monthly_task_assignees a
      where a.task_id = p_task_id on conflict (task_id, user_id) do nothing;
    end if;
  elsif priced_id is not null and item.active then
    if item.source_key is not null or item.created_monthly_by_claim then
      raise exception 'Only a task transferred from monthly work can be cancelled there' using errcode = '22023';
    end if;
    if item.status <> 'open' then
      raise exception 'Approved or paid tasks cannot be disabled' using errcode = '22023';
    end if;
    update public.priced_tasks set active = false, transferred_at = null, updated_at = now() where id = priced_id;
  end if;
end;
$$;

revoke all on function public.set_monthly_task_priced(bigint, boolean) from public, anon;
grant execute on function public.set_monthly_task_priced(bigint, boolean) to authenticated;

commit;
