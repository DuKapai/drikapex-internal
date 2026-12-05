-- Per-account notifications. Apply after monthly-task-teams.sql, priced-tasks.sql
-- and monthly-task-rollover.sql.
-- Kinds: task_assigned (a colleague assigned you) and task_deadline (the last
-- three days of the month while a monthly task is still in progress).
begin;

-- Reuses public.notifications (title, content, priority, created_by,
-- created_at) as a per-account inbox. The old broadcast announcements and the
-- notification_reads table are removed: read state is now notifications.read_at.
-- BACK UP BEFORE APPLYING: legacy announcement rows are deleted.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'notifications' and column_name = 'user_id'
  ) then
    delete from public.notifications;
  end if;
end;
$$;
drop table if exists public.notification_reads;

alter table public.notifications
  add column if not exists user_id uuid references public.profiles(id) on delete cascade,
  add column if not exists kind text,
  add column if not exists task_id bigint references public.monthly_tasks(id) on delete cascade,
  add column if not exists task_title text,
  add column if not exists report_month date,
  add column if not exists dedupe_key text,
  add column if not exists read_at timestamptz;
alter table public.notifications
  alter column user_id set not null,
  alter column kind set not null,
  alter column dedupe_key set not null;
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications
  add constraint notifications_kind_check check (kind in ('task_assigned', 'task_deadline'));
alter table public.notifications drop constraint if exists notifications_user_dedupe_key;
alter table public.notifications
  add constraint notifications_user_dedupe_key unique (user_id, dedupe_key);

create index if not exists notifications_user_created_idx
  on public.notifications (user_id, created_at desc);
create index if not exists notifications_unread_idx
  on public.notifications (user_id) where read_at is null;

alter table public.notifications enable row level security;
revoke all on public.notifications from public, anon, authenticated;
grant select, delete on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;

drop policy if exists drikapex_notifications_read on public.notifications;
drop policy if exists drikapex_notifications_create on public.notifications;
drop policy if exists drikapex_notifications_edit on public.notifications;
drop policy if exists drikapex_notifications_delete on public.notifications;
drop policy if exists notifications_select_own on public.notifications;
drop policy if exists notifications_update_own on public.notifications;
drop policy if exists notifications_delete_own on public.notifications;
create policy notifications_select_own on public.notifications
  for select to authenticated using (user_id = auth.uid());
create policy notifications_update_own on public.notifications
  for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy notifications_delete_own on public.notifications
  for delete to authenticated using (user_id = auth.uid());

-- set_monthly_task_assignees deletes and re-inserts every assignee. Remember
-- who was removed inside the transaction so people who stay on the task are
-- not told they were assigned again.
create or replace function public.remember_removed_task_assignee()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public
as $$
begin
  perform set_config(
    'drikapex.removed_assignees',
    coalesce(current_setting('drikapex.removed_assignees', true), '') ||
      ',' || old.task_id || ':' || old.user_id,
    true
  );
  return old;
end;
$$;

create or replace function public.notify_task_assignment()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  task_row record;
  actor_name text;
  assigned_by_owner boolean;
begin
  if new.assigned_by is null or new.assigned_by = new.user_id then
    return new;
  end if;
  if position(
    ',' || new.task_id || ':' || new.user_id || ',' in
    coalesce(current_setting('drikapex.removed_assignees', true), '') || ','
  ) > 0 then
    return new;
  end if;
  select t.title, t.report_month into task_row
  from public.monthly_tasks t where t.id = new.task_id;
  if not found then
    return new;
  end if;
  assigned_by_owner := public.drikapex_is_owner_user(new.assigned_by);
  select coalesce(nullif(btrim(p.display_name), ''), p.username) into actor_name
  from public.profiles p where p.id = new.assigned_by;
  if actor_name is null and assigned_by_owner then
    actor_name := 'Nguyễn Hoàng Dũng';
  end if;
  actor_name := coalesce(actor_name, 'Một đồng nghiệp');

  insert into public.notifications (
    user_id, kind, title, content, priority, task_id, task_title, report_month, created_by, dedupe_key
  ) values (
    new.user_id, 'task_assigned', 'Bạn có công việc mới',
    actor_name || case when assigned_by_owner
      then ' đã phân việc cho bạn thực hiện'
      else ' đã phân việc cho bạn cùng thực hiện' end,
    'NORMAL', new.task_id, task_row.title, task_row.report_month, new.assigned_by,
    'assigned:' || new.task_id || ':' || txid_current()
  ) on conflict (user_id, dedupe_key) do nothing;
  return new;
end;
$$;

revoke all on function public.remember_removed_task_assignee() from public, anon, authenticated;
revoke all on function public.notify_task_assignment() from public, anon, authenticated;

drop trigger if exists monthly_task_assignee_removed on public.monthly_task_assignees;
create trigger monthly_task_assignee_removed
  before delete on public.monthly_task_assignees
  for each row execute function public.remember_removed_task_assignee();

drop trigger if exists monthly_task_assignee_notify on public.monthly_task_assignees;
create trigger monthly_task_assignee_notify
  after insert on public.monthly_task_assignees
  for each row execute function public.notify_task_assignment();

-- Reminds assignees of in-progress tasks during the last three days of the
-- month (Asia/Ho_Chi_Minh). One notification per task, person and day.
create or replace function public.generate_task_deadline_notifications(p_user uuid default null)
returns integer
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  month_start date := date_trunc('month', (now() at time zone 'Asia/Ho_Chi_Minh'))::date;
  days_left integer;
  created integer := 0;
begin
  days_left := ((month_start + interval '1 month')::date - 1) - today;
  if p_user is null then
    delete from public.notifications where created_at < now() - interval '90 days';
  end if;
  if days_left > 2 then
    return 0;
  end if;
  insert into public.notifications (
    user_id, kind, title, content, priority, task_id, task_title, report_month, dedupe_key
  )
  select a.user_id, 'task_deadline',
    case days_left
      when 0 then 'Hôm nay là ngày cuối tháng'
      else 'Còn ' || (days_left + 1) || ' ngày cuối tháng'
    end,
    'Nếu chưa kịp hoàn thành, công việc này sẽ được chuyển sang tháng sau.',
    'HIGH', t.id, t.title, t.report_month, 'deadline:' || t.id || ':' || today
  from public.monthly_tasks t
  join public.monthly_task_assignees a on a.task_id = t.id
  join public.profiles p on p.id = a.user_id and p.status = 'ACTIVE'
  where t.report_month = month_start
    and t.status = 'Đang thực hiện'
    and (p_user is null or a.user_id = p_user)
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics created = row_count;
  return created;
end;
$$;

revoke all on function public.generate_task_deadline_notifications(uuid) from public, anon, authenticated;

-- The app calls this when an account signs in, so reminders still appear if
-- the scheduled job below is unavailable.
create or replace function public.sync_my_notifications()
returns integer
language plpgsql security definer
set search_path = pg_catalog, public
as $$
begin
  if auth.uid() is null or not public.monthly_tasks_active() then
    return 0;
  end if;
  return public.generate_task_deadline_notifications(auth.uid());
end;
$$;

revoke all on function public.sync_my_notifications() from public, anon;
grant execute on function public.sync_my_notifications() to authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule(
      'drikapex-task-deadline-notifications',
      '10 * * * *',
      'select public.generate_task_deadline_notifications();'
    );
  end if;
end;
$$;

commit;
