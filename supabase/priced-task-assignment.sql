-- Apply after priced-task-reconciliation.sql.
begin;

create or replace function public.set_priced_task_assignee(
  p_id bigint, p_user_id uuid, p_assigned boolean
) returns void language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  item public.priced_tasks%rowtype;
  actor uuid := auth.uid();
  monthly_id bigint;
  task_month date;
  current_month date := date_trunc('month', now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
  if actor is null or not public.monthly_tasks_active() or not public.drikapex_is_owner() then
    raise exception 'Only the owner can assign priced tasks' using errcode = '42501';
  end if;
  if p_user_id is null or p_assigned is null then
    raise exception 'Invalid assignee' using errcode = '22023';
  end if;
  if p_assigned and not exists (
    select 1 from public.profiles p where p.id = p_user_id and p.status = 'ACTIVE'
      and exists (select 1 from public.user_roles ur where ur.user_id = p.id)
  ) then
    raise exception 'Assignee must have an active profile' using errcode = '22023';
  end if;
  select * into item from public.priced_tasks where id = p_id and active for update;
  if not found then raise exception 'Task not found' using errcode = 'P0002'; end if;
  if item.status <> 'open' then
    raise exception 'Approved or paid task assignments cannot be changed' using errcode = '22023';
  end if;

  monthly_id := item.monthly_task_id;
  if monthly_id is null and p_assigned then
    perform public.monthly_task_assert_unlocked(current_month);
    insert into public.priced_task_assignees(task_id, user_id, received_at)
    values (p_id, p_user_id, now()) on conflict (task_id, user_id) do nothing;
    insert into public.monthly_tasks(report_month, title, group_name, status, assignee_id, created_by)
    values (current_month, item.title, 'CÔNG VIỆC CHUNG', 'Đang thực hiện', p_user_id, actor)
    returning id into monthly_id;
    update public.priced_tasks set monthly_task_id = monthly_id, created_monthly_by_claim = true,
      updated_at = now() where id = p_id;
    insert into public.monthly_task_assignees(task_id, user_id, assigned_by, assigned_at)
    select monthly_id, a.user_id, actor, coalesce(a.received_at, now())
    from public.priced_task_assignees a where a.task_id = p_id
    on conflict (task_id, user_id) do nothing;
    update public.monthly_tasks set group_name = 'MINECRAFT/PIKAMC' where id = monthly_id;
  elsif monthly_id is not null then
    select report_month into task_month from public.monthly_tasks where id = monthly_id for update;
    if not found then raise exception 'Monthly task not found' using errcode = 'P0002'; end if;
    perform public.monthly_task_assert_unlocked(task_month);
    if p_assigned then
      insert into public.monthly_task_assignees(task_id, user_id, assigned_by)
      values (monthly_id, p_user_id, actor) on conflict (task_id, user_id) do nothing;
    else
      delete from public.monthly_task_assignees where task_id = monthly_id and user_id = p_user_id;
    end if;
    update public.monthly_tasks set assignee_id = (
      select user_id from public.monthly_task_assignees
      where task_id = monthly_id order by assigned_at, user_id limit 1
    ) where id = monthly_id;
  else
    delete from public.priced_task_assignees where task_id = p_id and user_id = p_user_id;
  end if;
end;
$$;

revoke all on function public.set_priced_task_assignee(bigint, uuid, boolean) from public, anon;
grant execute on function public.set_priced_task_assignee(bigint, uuid, boolean) to authenticated;
commit;
