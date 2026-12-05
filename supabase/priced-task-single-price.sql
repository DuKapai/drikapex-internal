-- Apply after priced-task-reconciliation.sql and priced-task-assignment.sql.
-- Back up production and test on an isolated copy first.
begin;

do $$
begin
  if not exists (
    select 1 from pg_attribute
    where attrelid = 'public.priced_tasks'::regclass
      and attname = 'price_amount' and not attisdropped
  ) then
    alter table public.priced_tasks add column price_amount bigint check (price_amount >= 0);
    update public.priced_tasks
    set price_amount = coalesce(final_amount,
      case when price_max is null or price_max = price_min then price_min end);
  end if;
end;
$$;

create table if not exists public.priced_task_price_history (
  id bigint generated always as identity primary key,
  task_id bigint not null references public.priced_tasks(id) on delete restrict,
  old_amount bigint,
  new_amount bigint,
  paid_at timestamptz,
  changed_at timestamptz not null default now(),
  changed_by uuid not null references public.profiles(id)
);
alter table public.priced_task_price_history enable row level security;
revoke all on public.priced_task_price_history from public, anon, authenticated;
grant select on public.priced_task_price_history to authenticated;
drop policy if exists priced_task_price_history_read on public.priced_task_price_history;
create policy priced_task_price_history_read on public.priced_task_price_history
  for select to authenticated using (public.monthly_tasks_active() and public.drikapex_is_owner());

create or replace function public.save_priced_task_single_price(
  p_id bigint, p_title text, p_type text, p_price_amount bigint,
  p_expected_result text, p_last_revision text, p_description_image text, p_result_image text,
  p_expected_updated_at timestamptz, p_figma_url text, p_confirm_paid_change boolean
) returns bigint language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare item public.priced_tasks%rowtype;
  clean_url text := nullif(btrim(p_figma_url), '');
begin
  if not public.monthly_tasks_active() or not public.drikapex_is_owner() then
    raise exception 'Only the owner can manage tasks' using errcode = '42501';
  end if;
  if p_title is null or length(btrim(p_title)) not between 1 and 2000
    or (p_type is not null and p_type not in ('technology', 'design'))
    or (p_price_amount is not null and p_price_amount < 0) then
    raise exception 'Invalid task details' using errcode = '22023';
  end if;
  if clean_url is not null and clean_url !~* '^https://(www[.])?figma[.]com/' then
    raise exception 'Invalid Figma URL' using errcode = '22023';
  end if;
  if p_id is null then
    insert into public.priced_tasks(title, task_type, price_amount, expected_result,
      last_revision, description_image, result_image, figma_url, task_created_at)
    values (btrim(p_title), p_type, p_price_amount, nullif(btrim(p_expected_result), ''),
      nullif(btrim(p_last_revision), ''), p_description_image, p_result_image, clean_url, now())
    returning id into p_id;
    update public.priced_tasks set source_key = 'figma-created-' || p_id::text where id = p_id;
    return p_id;
  end if;

  select * into item from public.priced_tasks where id = p_id and active for update;
  if not found then raise exception 'Task not found' using errcode = 'P0002'; end if;
  if item.updated_at is distinct from p_expected_updated_at then
    raise exception 'Task changed; refresh before saving' using errcode = '40001';
  end if;
  if item.status = 'paid' and p_price_amount is distinct from item.price_amount then
    if p_confirm_paid_change is distinct from true then
      raise exception 'Unlock paid task price before changing it' using errcode = '22023';
    end if;
    if p_price_amount is null then
      raise exception 'Paid task price cannot be empty' using errcode = '22023';
    end if;
    insert into public.priced_task_price_history(task_id, old_amount, new_amount, paid_at, changed_by)
    values (p_id, item.price_amount, p_price_amount, item.paid_at, auth.uid());
  end if;
  if item.status = 'approved' and item.price_amount is not null and p_price_amount is null then
    raise exception 'Approved task price cannot be empty' using errcode = '22023';
  end if;
  if item.monthly_task_id is not null and item.title is distinct from btrim(p_title) then
    perform public.monthly_task_assert_unlocked((select report_month from public.monthly_tasks where id = item.monthly_task_id));
    update public.monthly_tasks set title = btrim(p_title) where id = item.monthly_task_id;
  end if;
  update public.priced_tasks set title = btrim(p_title), task_type = p_type,
    price_amount = p_price_amount, expected_result = nullif(btrim(p_expected_result), ''),
    last_revision = nullif(btrim(p_last_revision), ''), description_image = p_description_image,
    result_image = p_result_image, figma_url = clean_url, updated_at = now()
  where id = p_id;
  return p_id;
end;
$$;

create or replace function public.approve_priced_task_single_price(
  p_id bigint, p_expected_updated_at timestamptz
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
  if item.updated_at is distinct from p_expected_updated_at then
    raise exception 'Task changed; refresh before saving' using errcode = '40001';
  end if;
  if item.status <> 'open' then raise exception 'Task cannot be approved' using errcode = '22023'; end if;
  if item.price_amount is null then raise exception 'Set the task price before approval' using errcode = '22023'; end if;
  update public.priced_tasks set status = 'approved', final_amount = item.price_amount,
    approved_at = now(), paid_at = null, updated_at = now() where id = p_id;
end;
$$;

create or replace function public.pay_priced_task_single_price(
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
    or item.price_amount is distinct from p_expected_amount then
    raise exception 'Task changed; refresh before saving' using errcode = '40001';
  end if;
  if item.status <> 'approved' then raise exception 'Approve the task before payment' using errcode = '22023'; end if;
  if item.price_amount is null then raise exception 'Set the task price before payment' using errcode = '22023'; end if;
  update public.priced_tasks set status = 'paid', final_amount = item.price_amount,
    paid_at = now(), updated_at = now() where id = p_id;
end;
$$;

-- The original link routine checks the legacy columns; protect the new price
-- before it can archive an existing priced record during a merge.
do $$
begin
  if to_regprocedure('public.link_priced_task_before_single_price(bigint,bigint)') is null then
    alter function public.link_priced_task(bigint, bigint) rename to link_priced_task_before_single_price;
  end if;
end;
$$;
create or replace function public.link_priced_task(p_id bigint, p_monthly_id bigint)
returns void language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare existing_amount bigint; source_monthly_id bigint;
begin
  if not public.monthly_tasks_active() or not public.drikapex_is_owner() then
    raise exception 'Only the owner can link tasks' using errcode = '42501';
  end if;
  select monthly_task_id into source_monthly_id from public.priced_tasks where id = p_id and active for update;
  if not found then raise exception 'Task not found' using errcode = 'P0002'; end if;
  perform id from public.monthly_tasks
    where id = p_monthly_id or id = source_monthly_id order by id for update;
  select price_amount into existing_amount from public.priced_tasks
    where monthly_task_id = p_monthly_id for update;
  if found and existing_amount is not null then
    raise exception 'Monthly task already has a priced record with details; review it before linking' using errcode = '22023';
  end if;
  perform public.link_priced_task_before_single_price(p_id, p_monthly_id);
end;
$$;

revoke all on function public.save_priced_task_single_price(bigint,text,text,bigint,text,text,text,text,timestamptz,text,boolean) from public, anon;
revoke all on function public.approve_priced_task_single_price(bigint,timestamptz) from public, anon;
revoke all on function public.pay_priced_task_single_price(bigint,bigint,timestamptz) from public, anon;
grant execute on function public.save_priced_task_single_price(bigint,text,text,bigint,text,text,text,text,timestamptz,text,boolean) to authenticated;
grant execute on function public.approve_priced_task_single_price(bigint,timestamptz) to authenticated;
grant execute on function public.pay_priced_task_single_price(bigint,bigint,timestamptz) to authenticated;
revoke all on function public.link_priced_task_before_single_price(bigint,bigint) from public, anon, authenticated;
revoke all on function public.link_priced_task(bigint,bigint) from public, anon;
grant execute on function public.link_priced_task(bigint,bigint) to authenticated;

revoke execute on function public.save_priced_task(bigint,text,text,bigint,bigint,text,text,text,text,timestamptz) from public, anon, authenticated;
revoke execute on function public.save_priced_task_with_reference(bigint,text,text,bigint,bigint,text,text,text,text,timestamptz,text) from public, anon, authenticated;
revoke execute on function public.approve_priced_task(bigint,bigint,timestamptz) from public, anon, authenticated;
revoke execute on function public.pay_priced_task(bigint,bigint,timestamptz) from public, anon, authenticated;

commit;
