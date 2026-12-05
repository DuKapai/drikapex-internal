-- Apply after priced-tasks.sql, priced-task-image-uploads.sql and monthly-task-rollover.sql.
-- Back up production and test on an isolated copy before applying.
begin;

alter table public.priced_tasks add column if not exists final_amount bigint
  check (final_amount >= 0);
alter table public.priced_tasks add column if not exists figma_url text
  check (figma_url is null or figma_url ~* '^https://(www[.])?figma[.]com/');

-- Standalone tasks are created from the first pricing page. Preserve that
-- origin if they are later linked to an existing monthly task.
update public.priced_tasks
set source_key = 'figma-created-' || id::text
where source_key is null and (monthly_task_id is null or created_monthly_by_claim);

create or replace function public.priced_task_financial_guard()
returns trigger language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if old.status <> 'open' and
    (new.price_min is distinct from old.price_min or new.price_max is distinct from old.price_max) then
    raise exception 'Reopen the task before changing its estimated price' using errcode = '22023';
  end if;
  if old.status = 'paid' and (new.final_amount is distinct from old.final_amount or new.status <> 'paid') then
    raise exception 'Paid task financial details cannot be changed' using errcode = '22023';
  end if;
  if old.status = 'approved' and new.status = 'approved'
    and old.final_amount is not null and new.final_amount is distinct from old.final_amount then
    raise exception 'Reopen the task before changing the final amount' using errcode = '22023';
  end if;
  if old.status = 'open' and new.status = 'approved' and new.final_amount is null then
    raise exception 'Confirm a final amount before approval' using errcode = '22023';
  end if;
  if old.status <> 'paid' and new.status = 'paid' and new.final_amount is null then
    raise exception 'Confirm a final amount before payment' using errcode = '22023';
  end if;
  return new;
end;
$$;
drop trigger if exists priced_task_financial_guard on public.priced_tasks;
create trigger priced_task_financial_guard before update on public.priced_tasks
for each row execute function public.priced_task_financial_guard();
revoke all on function public.priced_task_financial_guard() from public, anon, authenticated;

create or replace function public.approve_priced_task(
  p_id bigint, p_final_amount bigint, p_expected_updated_at timestamptz
) returns void language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare item public.priced_tasks%rowtype;
begin
  if not public.monthly_tasks_active() or not public.drikapex_is_owner() then
    raise exception 'Only the owner can manage tasks' using errcode = '42501';
  end if;
  if p_final_amount is null or p_final_amount < 0 then
    raise exception 'Invalid final amount' using errcode = '22023';
  end if;
  select * into item from public.priced_tasks where id = p_id and active for update;
  if not found then raise exception 'Task not found' using errcode = 'P0002'; end if;
  if item.updated_at is distinct from p_expected_updated_at then
    raise exception 'Task changed; refresh before saving' using errcode = '40001';
  end if;
  if item.status = 'open' then
    update public.priced_tasks set status = 'approved', final_amount = p_final_amount,
      approved_at = now(), paid_at = null, updated_at = now() where id = p_id;
  elsif item.status = 'approved' and item.final_amount is null then
    update public.priced_tasks set final_amount = p_final_amount, updated_at = now() where id = p_id;
  else
    raise exception 'Task cannot be approved or reconciled' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.approve_priced_task(bigint, bigint, timestamptz) from public, anon;
grant execute on function public.approve_priced_task(bigint, bigint, timestamptz) to authenticated;

create or replace function public.pay_priced_task(
  p_id bigint, p_expected_amount bigint, p_expected_updated_at timestamptz
) returns void language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare item public.priced_tasks%rowtype;
begin
  if not public.monthly_tasks_active() or not public.drikapex_is_owner() then
    raise exception 'Only the owner can manage tasks' using errcode = '42501';
  end if;
  select * into item from public.priced_tasks where id = p_id and active for update;
  if not found then raise exception 'Task not found' using errcode = 'P0002'; end if;
  if item.updated_at is distinct from p_expected_updated_at
    or item.final_amount is distinct from p_expected_amount then
    raise exception 'Task changed; refresh before saving' using errcode = '40001';
  end if;
  if item.status <> 'approved' then
    raise exception 'Approve the task before payment' using errcode = '22023';
  end if;
  if item.final_amount is null then
    raise exception 'Confirm a final amount before payment' using errcode = '22023';
  end if;
  update public.priced_tasks set status = 'paid', paid_at = now(), updated_at = now()
    where id = p_id;
end;
$$;
revoke all on function public.pay_priced_task(bigint, bigint, timestamptz) from public, anon;
grant execute on function public.pay_priced_task(bigint, bigint, timestamptz) to authenticated;

create or replace function public.set_priced_task_status(p_id bigint, p_status text)
returns void language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare item public.priced_tasks%rowtype;
begin
  if not public.monthly_tasks_active() or not public.drikapex_is_owner() then
    raise exception 'Only the owner can manage tasks' using errcode = '42501';
  end if;
  select * into item from public.priced_tasks where id = p_id and active for update;
  if not found then raise exception 'Task not found' using errcode = 'P0002'; end if;
  if p_status is null or p_status not in ('open', 'approved', 'paid') then
    raise exception 'Invalid task status' using errcode = '22023';
  end if;
  if item.status = 'open' and p_status = 'approved' then
    raise exception 'Confirm a final amount before approval' using errcode = '22023';
  end if;
  if item.status = 'open' and p_status = 'paid' then
    raise exception 'Approve the task before payment' using errcode = '22023';
  end if;
  if item.status <> 'paid' and p_status = 'paid' then
    raise exception 'Confirm payment against the current task version' using errcode = '22023';
  end if;
  if item.status = 'paid' and p_status <> 'paid' then
    raise exception 'Paid tasks cannot be reopened' using errcode = '22023';
  end if;
  update public.priced_tasks set status = p_status,
    final_amount = case when p_status = 'open' then null else final_amount end,
    approved_at = case when p_status = 'open' then null else approved_at end,
    paid_at = case when p_status = 'paid' and item.status <> 'paid' then now()
      when p_status <> 'paid' then null else paid_at end,
    updated_at = now() where id = p_id;
end;
$$;

create or replace function public.save_priced_task_with_reference(
  p_id bigint, p_title text, p_type text, p_price_min bigint, p_price_max bigint,
  p_expected_result text, p_last_revision text, p_description_image text, p_result_image text,
  p_expected_updated_at timestamptz, p_figma_url text
) returns bigint language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare result_id bigint; clean_url text := nullif(btrim(p_figma_url), '');
begin
  if clean_url is not null and clean_url !~* '^https://(www[.])?figma[.]com/' then
    raise exception 'Invalid Figma URL' using errcode = '22023';
  end if;
  result_id := public.save_priced_task(p_id, p_title, p_type, p_price_min, p_price_max,
    p_expected_result, p_last_revision, p_description_image, p_result_image, p_expected_updated_at);
  update public.priced_tasks set figma_url = clean_url,
    source_key = case when p_id is null then 'figma-created-' || result_id::text else source_key end
  where id = result_id;
  return result_id;
end;
$$;
revoke all on function public.save_priced_task_with_reference(bigint,text,text,bigint,bigint,text,text,text,text,timestamptz,text) from public, anon;
grant execute on function public.save_priced_task_with_reference(bigint,text,text,bigint,bigint,text,text,text,text,timestamptz,text) to authenticated;

create or replace function public.list_priced_task_months()
returns table(priced_task_id bigint, report_month date, work_date date, carried_from_month date, in_progress boolean)
language plpgsql stable security definer
set search_path = pg_catalog, public
as $$
begin
  if not public.monthly_tasks_active() then
    raise exception 'Active account required' using errcode = '42501';
  end if;
  return query select p.id, m.report_month, m.work_date, m.carried_from_month, coalesce(m.status = 'Đang thực hiện', false)
    from public.priced_tasks p join public.monthly_tasks m on m.id = p.monthly_task_id
    where p.active;
end;
$$;
revoke all on function public.list_priced_task_months() from public, anon;
grant execute on function public.list_priced_task_months() to authenticated;

commit;
