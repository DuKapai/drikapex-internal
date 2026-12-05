-- Apply after monthly-task-locks.sql. Requires the pg_cron extension.
-- Run in a transaction so the application never sees a partial installation.
begin;

create extension if not exists pg_cron with schema pg_catalog;

alter table public.monthly_tasks
  add column if not exists carried_from_month date;

create or replace function public.rollover_monthly_tasks()
returns integer
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  current_report_month date := date_trunc('month', now() at time zone 'Asia/Ho_Chi_Minh')::date;
  moved_count integer;
begin
  -- The existing lock trigger serializes these updates against month locking.
  update public.monthly_tasks t
  set carried_from_month = t.report_month,
      report_month = current_report_month,
      updated_at = now()
  where t.report_month < current_report_month
    and t.status = 'Đang thực hiện'
    and not exists (
      select 1 from public.monthly_task_month_locks l
      where l.report_month = t.report_month and l.locked
    );
  get diagnostics moved_count = row_count;
  return moved_count;
end;
$$;

revoke all on function public.rollover_monthly_tasks() from public, anon, authenticated;

-- Hourly retries also cover an unavailable database at the month boundary.
-- A named job is updated, rather than duplicated, if this migration is rerun.
select cron.schedule(
  'drikapex-monthly-task-rollover',
  '5 * * * *',
  $job$select public.rollover_monthly_tasks();$job$
);

commit;
