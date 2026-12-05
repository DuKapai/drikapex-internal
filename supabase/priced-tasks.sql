-- Apply after monthly-report-sections.sql, monthly-task-locks.sql, and
-- permission-control.sql. Review and back up the project before applying.
begin;

create table if not exists public.priced_tasks (
  id bigint generated always as identity primary key,
  monthly_task_id bigint unique references public.monthly_tasks(id) on delete restrict,
  created_monthly_by_claim boolean not null default false,
  source_key text unique,
  title text not null check (length(btrim(title)) between 1 and 2000),
  task_type text check (task_type in ('technology', 'design')),
  price_min bigint check (price_min >= 0),
  price_max bigint check (price_max >= price_min),
  description_image text,
  expected_result text,
  result_image text,
  last_revision text,
  status text not null default 'open' check (status in ('open', 'approved', 'paid')),
  task_created_at timestamptz,
  approved_at timestamptz,
  paid_at timestamptz,
  imported_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  active boolean not null default true,
  check (price_min is not null or price_max is null)
);

alter table public.priced_tasks add column if not exists created_monthly_by_claim boolean not null default false;

create table if not exists public.priced_task_assignees (
  task_id bigint not null references public.priced_tasks(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete restrict,
  received_at timestamptz,
  primary key (task_id, user_id)
);

create table if not exists public.priced_task_merge_history (
  id bigint generated always as identity primary key,
  priced_task_id bigint not null references public.priced_tasks(id) on delete restrict,
  source_monthly_task_id bigint not null unique,
  target_monthly_task_id bigint not null references public.monthly_tasks(id) on delete restrict,
  source_snapshot jsonb not null,
  assignee_snapshot jsonb not null,
  priced_snapshot jsonb not null,
  merged_at timestamptz not null default now(),
  merged_by uuid not null references public.profiles(id)
);

alter table public.priced_tasks enable row level security;
alter table public.priced_task_assignees enable row level security;
alter table public.priced_task_merge_history enable row level security;
revoke all on public.priced_tasks, public.priced_task_assignees, public.priced_task_merge_history from public, anon, authenticated;
grant select on public.priced_tasks, public.priced_task_assignees to authenticated;
grant select on public.priced_task_merge_history to authenticated;

drop policy if exists priced_task_merge_history_read on public.priced_task_merge_history;
create policy priced_task_merge_history_read on public.priced_task_merge_history for select to authenticated
  using (public.monthly_tasks_active() and public.drikapex_is_owner());

drop policy if exists priced_tasks_read on public.priced_tasks;
create policy priced_tasks_read on public.priced_tasks for select to authenticated
  using (public.monthly_tasks_active() and active);

drop policy if exists priced_task_assignees_read on public.priced_task_assignees;
create policy priced_task_assignees_read on public.priced_task_assignees for select to authenticated
  using (public.monthly_tasks_active() and exists (
    select 1 from public.priced_tasks t where t.id = task_id and t.active
  ));

create or replace function public.priced_task_is_minecraft(p_group text)
returns boolean language sql immutable
set search_path = pg_catalog
as $$ select upper(regexp_replace(btrim(coalesce(p_group, '')), '\s+', '', 'g')) = 'MINECRAFT/PIKAMC'; $$;

create or replace function public.priced_task_sync_assignee()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare priced_id bigint;
begin
  select id into priced_id from public.priced_tasks
    where monthly_task_id = coalesce(new.task_id, old.task_id) and active;
  if priced_id is not null then
    if tg_op = 'DELETE' then
      delete from public.priced_task_assignees where task_id = priced_id and user_id = old.user_id;
    else
      insert into public.priced_task_assignees(task_id, user_id, received_at)
      values (priced_id, new.user_id, new.assigned_at)
      on conflict (task_id, user_id) do nothing;
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

drop trigger if exists priced_task_sync_assignee on public.monthly_task_assignees;
create trigger priced_task_sync_assignee after insert or delete on public.monthly_task_assignees
for each row execute function public.priced_task_sync_assignee();

create or replace function public.priced_task_guard_assignee()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare target_id bigint; task_status text;
begin
  if tg_op = 'DELETE' then target_id := old.task_id; else target_id := new.task_id; end if;
  select status into task_status from public.priced_tasks
    where monthly_task_id = target_id and active for update;
  if found and task_status <> 'open' then
    raise exception 'Approved or paid task assignments cannot be changed' using errcode = '22023';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

drop trigger if exists priced_task_guard_assignee on public.monthly_task_assignees;
create trigger priced_task_guard_assignee before insert or delete on public.monthly_task_assignees
for each row execute function public.priced_task_guard_assignee();

-- Keep existing assignments intact so their original received timestamps survive edits.
create or replace function public.set_monthly_task_assignees(
  p_task_id bigint, p_assignee_ids uuid[], p_expected_assignee_ids uuid[]
) returns void language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare actor uuid := auth.uid(); target_id uuid; current_ids uuid[]; expected_ids uuid[];
  locked_task_id bigint;
begin
  if actor is null or not public.monthly_tasks_active()
    or not public.drikapex_has_permission('monthly_tasks.edit') then
    raise exception 'Active authenticated account required' using errcode = '42501';
  end if;
  select id into locked_task_id from public.monthly_tasks where id = p_task_id for update;
  if locked_task_id is null then raise exception 'Task not found' using errcode = 'P0002'; end if;
  select array_agg(user_id order by user_id) into current_ids
    from public.monthly_task_assignees where task_id = p_task_id;
  select array_agg(user_id order by user_id) into expected_ids
    from unnest(coalesce(p_expected_assignee_ids, '{}'::uuid[])) user_id;
  if current_ids is distinct from expected_ids then
    raise exception 'Assignee list changed; refresh before saving' using errcode = '40001';
  end if;
  if not public.drikapex_has_permission('monthly_tasks.assign')
    and not public.monthly_task_is_assigned(p_task_id) then
    raise exception 'You cannot edit this task' using errcode = '42501';
  end if;
  if p_assignee_ids is null or cardinality(p_assignee_ids) = 0
    or exists (select 1 from unnest(p_assignee_ids) id where id is null)
    or (select count(distinct id) from unnest(p_assignee_ids) id) <> cardinality(p_assignee_ids) then
    raise exception 'Select at least one unique assignee' using errcode = '22023';
  end if;
  if not public.drikapex_is_owner() and not (actor = any(p_assignee_ids)) then
    raise exception 'Include yourself when assigning colleagues' using errcode = '42501';
  end if;
  if exists (select 1 from unnest(p_assignee_ids) selected(user_id)
    where not exists (select 1 from public.profiles profile
      where profile.id = selected.user_id and profile.status = 'ACTIVE'
        and exists (select 1 from public.user_roles ur where ur.user_id = profile.id))) then
    raise exception 'All assignees must have active profiles' using errcode = '22023';
  end if;
  delete from public.monthly_task_assignees
    where task_id = p_task_id and not (user_id = any(p_assignee_ids));
  foreach target_id in array p_assignee_ids loop
    insert into public.monthly_task_assignees (task_id, user_id, assigned_by)
      values (p_task_id, target_id, actor) on conflict (task_id, user_id) do nothing;
  end loop;
  update public.monthly_tasks
    set assignee_id = case when actor = any(p_assignee_ids) then actor else p_assignee_ids[1] end
    where id = p_task_id;
end;
$$;

create or replace function public.priced_task_auto_link()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare priced_id bigint;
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
  if not public.priced_task_is_minecraft(new.group_name)
    or exists (select 1 from public.monthly_task_month_locks l
      where l.report_month = new.report_month and l.locked) then
    return new;
  end if;
  insert into public.priced_tasks(monthly_task_id, title, status, task_created_at)
  values (
    new.id, new.title,
    case when tg_op = 'UPDATE' and new.report_month < date_trunc('month', now() at time zone 'Asia/Ho_Chi_Minh')::date
      and new.status in ('Đã hoàn thành', 'Ðã hoàn thành', 'Hoàn thành')
      then 'paid' else 'open' end,
    new.work_date::timestamp at time zone 'Asia/Ho_Chi_Minh'
  )
  on conflict (monthly_task_id) do update set active = true, title = excluded.title,
    task_created_at = excluded.task_created_at, updated_at = now()
    where not priced_tasks.active;
  select id into priced_id from public.priced_tasks where monthly_task_id = new.id and active;
  if priced_id is not null then
    delete from public.priced_task_assignees p where p.task_id = priced_id
      and not exists (select 1 from public.monthly_task_assignees a
        where a.task_id = new.id and a.user_id = p.user_id);
    insert into public.priced_task_assignees(task_id, user_id, received_at)
    select priced_id, a.user_id, a.assigned_at
    from public.monthly_task_assignees a where a.task_id = new.id
    on conflict (task_id, user_id) do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists priced_task_auto_link on public.monthly_tasks;
create trigger priced_task_auto_link after insert or update of group_name, title, work_date on public.monthly_tasks
for each row execute function public.priced_task_auto_link();

-- A locked report is intentionally excluded from the initial import.
insert into public.priced_tasks(monthly_task_id, title, status, task_created_at)
select t.id, t.title,
  case when t.report_month < date_trunc('month', now() at time zone 'Asia/Ho_Chi_Minh')::date
    and t.status in ('Đã hoàn thành', 'Ðã hoàn thành', 'Hoàn thành')
    then 'paid' else 'open' end,
  t.work_date::timestamp at time zone 'Asia/Ho_Chi_Minh'
from public.monthly_tasks t
where public.priced_task_is_minecraft(t.group_name)
  and not exists (select 1 from public.monthly_task_month_locks l
    where l.report_month = t.report_month and l.locked)
on conflict (monthly_task_id) do nothing;

insert into public.priced_task_assignees(task_id, user_id, received_at)
select p.id, a.user_id, null
from public.priced_tasks p join public.monthly_task_assignees a on a.task_id = p.monthly_task_id
on conflict (task_id, user_id) do nothing;

do $$
begin
  if (select count(*) from public.profiles where lower(btrim(username)) = 'truong0003') <> 1
    or (select count(*) from public.profiles where lower(btrim(username)) = 'phong0002') <> 1 then
    raise exception 'Cannot uniquely map Figma assignees to profiles';
  end if;
end;
$$;

do $$
begin
if not exists (select 1 from public.priced_tasks where source_key = 'figma-01') then
insert into public.priced_tasks(source_key, title, task_type, price_min, price_max, status, expected_result)
values
 ('figma-01', 'Đề xuất nên có lệnh hide or show infor player để mọi người có thể tự điều chỉnh khung infor', 'technology', 100000, null, 'open', null),
 ('figma-02', 'Fix lại show đúng skin admin với account crack & premium', 'technology', 300000, null, 'open', null),
 ('figma-03', 'Vẫn phá được map; đề xuất thêm cảnh báo <tên người chơi> không được phá map', 'technology', 50000, null, 'paid', null),
 ('figma-04', 'Chưa show realtime live; đề xuất chỉ lấy hh/mm bỏ ss', 'technology', 100000, null, 'paid', null),
 ('figma-05', 'Đề xuất tự design skin riêng cho các npc của server', 'design', 50000, null, 'open', null),
 ('figma-06', 'Yêu cầu build lại quốc kỳ cho nhìn góc nào cũng thấy cân đều', 'design', 50000, null, 'paid', null),
 ('figma-07', 'Nên build thêm một Logo hoặc Tên thương hiệu ngay trên sau phía Quốc kì', 'design', 100000, null, 'paid', null),
 ('figma-08', 'Build thêm một khu parkour có đích đến với phần thưởng 1 huyết tinh', 'design', 100000, null, 'open', null),
 ('figma-09', 'Build đài phun nước mix lava hình đầu rồng', 'design', 100000, null, 'open', null),
 ('figma-10', 'Thêm chế độ chơi Pillar với 7 map random', 'technology', 500000, null, 'open', null),
 ('figma-11', 'Chuẩn hóa lại bộ plugins và ghi chú từng chức năng của mỗi plugins', 'technology', 250000, null, 'open', null),
 ('figma-12', 'Fix lỗi đăng nhập bằng PE', 'technology', 20000, null, 'paid', null),
 ('figma-13', 'Tạo khu thư viện & khóa Tinimo trong đó auto đăng nhập vào là mặc định trong thư viện', 'technology', 100000, null, 'paid', null),
 ('figma-14', 'Mở rộng phạm vi phiên bản Minecraft truy cập', 'technology', 500000, null, 'approved', 'Phạm vi các phiên bản có thể join server 1.12.x - 26.3.x'),
 ('figma-15', 'Build khu câu cá + afk + thư viện sách chill', 'design', 200000, null, 'paid', null),
 ('figma-16', 'Nhạc background theo từng khu vực + nhạc riêng khi đến Blood Moon', 'technology', 50000, 100000, 'open', null),
 ('figma-17', 'Tự design các skin npc riêng cho từng shop hoặc lấy skin của các thành viên nội bộ', 'design', 20000, 100000, 'open', null),
 ('figma-18', 'Đổi tên từ FIREDRAGON thành DRIKAPEX', 'technology', 50000, null, 'open', null),
 ('figma-19', 'Tạo sảnh chờ thông báo và tóm tắt giới thiệu cho máy chủ khi bảo trì hoặc lỗi truy cập', 'technology', 200000, null, 'open', null),
 ('figma-20', 'Build lại 2 skin độc nhất cho FiredragonDKP và Panda', 'design', 100000, null, 'open', null),
 ('figma-21', 'Cài mic nói chuyện trong server, âm lượng to nhỏ theo khoảng cách', 'technology', 200000, null, 'open', null)
on conflict (source_key) do nothing;

insert into public.priced_task_assignees(task_id, user_id, received_at)
select t.id, p.id, null
from (values
  ('figma-01', 'truong0003'), ('figma-04', 'phong0002'),
  ('figma-06', 'truong0003'), ('figma-07', 'truong0003'),
  ('figma-08', 'phong0002'), ('figma-12', 'truong0003'),
  ('figma-13', 'phong0002'), ('figma-15', 'phong0002'),
  ('figma-18', 'truong0003')
) as source(source_key, username)
join public.priced_tasks t on t.source_key = source.source_key
join public.profiles p on lower(btrim(p.username)) = source.username
on conflict (task_id, user_id) do nothing;
end if;
end;
$$;

create or replace function public.set_priced_task_claim(p_id bigint, p_claim boolean)
returns void language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  item public.priced_tasks%rowtype;
  actor uuid := auth.uid();
  monthly_id bigint;
  current_month date := date_trunc('month', now() at time zone 'Asia/Ho_Chi_Minh')::date;
  task_month date;
begin
  if actor is null or not public.monthly_tasks_active() or p_claim is null then
    raise exception 'Active account required' using errcode = '42501';
  end if;
  select * into item from public.priced_tasks where id = p_id and active for update;
  if not found then raise exception 'Task not found' using errcode = 'P0002'; end if;
  if item.status <> 'open' then
    raise exception 'Approved or paid tasks cannot be claimed' using errcode = '22023';
  end if;
  monthly_id := item.monthly_task_id;
  if monthly_id is null and p_claim then
    insert into public.priced_task_assignees(task_id, user_id, received_at)
    values (p_id, actor, now()) on conflict (task_id, user_id) do nothing;
    perform public.monthly_task_assert_unlocked(current_month);
    insert into public.monthly_tasks(report_month, title, group_name, status, assignee_id, created_by)
    values (current_month, item.title, 'CÔNG VIỆC CHUNG', 'Đang thực hiện', actor, actor)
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
    if p_claim then
      insert into public.monthly_task_assignees(task_id, user_id, assigned_by)
      values (monthly_id, actor, actor) on conflict (task_id, user_id) do nothing;
    else
      delete from public.monthly_task_assignees where task_id = monthly_id and user_id = actor;
    end if;
    update public.monthly_tasks
    set assignee_id = (select user_id from public.monthly_task_assignees
      where task_id = monthly_id order by assigned_at, user_id limit 1)
    where id = monthly_id;
  else
    delete from public.priced_task_assignees where task_id = p_id and user_id = actor;
  end if;
end;
$$;

create or replace function public.save_priced_task(
  p_id bigint, p_title text, p_type text, p_price_min bigint, p_price_max bigint,
  p_expected_result text, p_last_revision text, p_description_image text, p_result_image text,
  p_expected_updated_at timestamptz
) returns bigint language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare item public.priced_tasks%rowtype;
begin
  if not public.monthly_tasks_active() or not public.drikapex_is_owner() then
    raise exception 'Only the owner can manage tasks' using errcode = '42501';
  end if;
  if p_title is null or length(btrim(p_title)) not between 1 and 2000
    or (p_type is not null and p_type not in ('technology', 'design'))
    or (p_price_min is not null and p_price_min < 0)
    or (p_price_max is not null and (p_price_min is null or p_price_max < p_price_min)) then
    raise exception 'Invalid task details' using errcode = '22023';
  end if;
  if p_id is null then
    insert into public.priced_tasks(title, task_type, price_min, price_max, expected_result,
      last_revision, description_image, result_image, task_created_at)
    values (btrim(p_title), p_type, p_price_min, p_price_max, nullif(btrim(p_expected_result), ''),
      nullif(btrim(p_last_revision), ''), p_description_image, p_result_image, now())
    returning id into p_id;
  else
    select * into item from public.priced_tasks where id = p_id and active for update;
    if not found then raise exception 'Task not found' using errcode = 'P0002'; end if;
    if item.updated_at is distinct from p_expected_updated_at then
      raise exception 'Task changed; refresh before saving' using errcode = '40001';
    end if;
    if item.monthly_task_id is not null and item.title is distinct from btrim(p_title) then
      perform public.monthly_task_assert_unlocked((select report_month from public.monthly_tasks where id = item.monthly_task_id));
      update public.monthly_tasks set title = btrim(p_title) where id = item.monthly_task_id;
    end if;
    update public.priced_tasks set title = btrim(p_title), task_type = p_type,
      price_min = p_price_min, price_max = p_price_max,
      expected_result = nullif(btrim(p_expected_result), ''),
      last_revision = nullif(btrim(p_last_revision), ''),
      description_image = p_description_image, result_image = p_result_image,
      updated_at = now() where id = p_id;
  end if;
  return p_id;
end;
$$;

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
  if p_status not in ('open', 'approved', 'paid') or p_status is null then
    raise exception 'Invalid task status' using errcode = '22023';
  end if;
  if item.status = 'open' and p_status = 'paid' then
    raise exception 'Approve the task before payment' using errcode = '22023';
  end if;
  if item.status = 'paid' and p_status <> 'paid' then
    raise exception 'Paid tasks cannot be reopened' using errcode = '22023';
  end if;
  update public.priced_tasks set status = p_status,
    approved_at = case when p_status = 'open' then null
      when item.status = 'open' then now() else approved_at end,
    paid_at = case when p_status = 'paid' and item.status <> 'paid' then now()
      when p_status <> 'paid' then null else paid_at end,
    updated_at = now() where id = p_id;
end;
$$;

create or replace function public.set_monthly_task_priced(p_task_id bigint, p_enabled boolean)
returns void language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare task public.monthly_tasks%rowtype; priced_id bigint; priced_status text;
begin
  if not public.monthly_tasks_active() or not public.drikapex_is_owner() then
    raise exception 'Only the owner can manage tasks' using errcode = '42501';
  end if;
  if p_enabled is null then raise exception 'Invalid selection' using errcode = '22023'; end if;
  select * into task from public.monthly_tasks where id = p_task_id for update;
  if not found then raise exception 'Monthly task not found' using errcode = 'P0002'; end if;
  perform public.monthly_task_assert_unlocked(task.report_month);
  select id, status into priced_id, priced_status from public.priced_tasks where monthly_task_id = p_task_id for update;
  if p_enabled then
    if priced_id is null then
      insert into public.priced_tasks(monthly_task_id, title, task_created_at)
      values (task.id, task.title, task.work_date::timestamp at time zone 'Asia/Ho_Chi_Minh')
      returning id into priced_id;
      insert into public.priced_task_assignees(task_id, user_id, received_at)
      select priced_id, a.user_id, a.assigned_at from public.monthly_task_assignees a
      where a.task_id = p_task_id;
    else
      update public.priced_tasks set active = true, title = task.title,
        task_created_at = task.work_date::timestamp at time zone 'Asia/Ho_Chi_Minh',
        updated_at = now() where id = priced_id;
      delete from public.priced_task_assignees where task_id = priced_id
        and not exists (select 1 from public.monthly_task_assignees a
          where a.task_id = p_task_id and a.user_id = priced_task_assignees.user_id);
      insert into public.priced_task_assignees(task_id, user_id, received_at)
      select priced_id, a.user_id, a.assigned_at from public.monthly_task_assignees a
      where a.task_id = p_task_id on conflict (task_id, user_id) do nothing;
    end if;
  elsif priced_id is not null then
    if priced_status <> 'open' then
      raise exception 'Approved or paid tasks cannot be disabled' using errcode = '22023';
    end if;
    update public.priced_tasks set active = false, updated_at = now() where id = priced_id;
  end if;
end;
$$;

create or replace function public.link_priced_task(p_id bigint, p_monthly_id bigint)
returns void language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare item public.priced_tasks%rowtype; existing public.priced_tasks%rowtype;
  task public.monthly_tasks%rowtype; source_task public.monthly_tasks%rowtype;
  actor uuid := auth.uid(); target_month date;
begin
  if not public.monthly_tasks_active() or not public.drikapex_is_owner() then
    raise exception 'Only the owner can link tasks' using errcode = '42501';
  end if;
  select * into item from public.priced_tasks where id = p_id and active for update;
  if not found then raise exception 'Task not found' using errcode = 'P0002'; end if;
  if item.monthly_task_id = p_monthly_id then
    raise exception 'Task is already linked to monthly work' using errcode = '22023';
  end if;
  if item.monthly_task_id is not null and not item.created_monthly_by_claim then
    raise exception 'Only a task automatically created by claiming can be merged' using errcode = '22023';
  end if;
  perform id from public.monthly_tasks
    where id = p_monthly_id or id = item.monthly_task_id order by id for update;
  select * into task from public.monthly_tasks where id = p_monthly_id;
  if not found then raise exception 'Monthly task not found' using errcode = 'P0002'; end if;
  if item.monthly_task_id is not null then
    select * into source_task from public.monthly_tasks where id = item.monthly_task_id;
    if not found then raise exception 'Source monthly task not found' using errcode = 'P0002'; end if;
  end if;
  for target_month in select distinct m from unnest(array[task.report_month, source_task.report_month]) m
    where m is not null order by m
  loop
    perform public.monthly_task_assert_unlocked(target_month);
  end loop;
  select * into existing from public.priced_tasks where monthly_task_id = p_monthly_id for update;
  if found then
    if existing.status <> 'open' or existing.price_min is not null or existing.task_type is not null
      or existing.description_image is not null or existing.result_image is not null
      or existing.expected_result is not null or existing.last_revision is not null then
      raise exception 'Monthly task already has a priced record with details; review it before linking' using errcode = '22023';
    end if;
  end if;
  insert into public.monthly_task_assignees(task_id, user_id, assigned_by, assigned_at)
  select p_monthly_id, a.user_id, actor, coalesce(a.received_at, now())
  from public.priced_task_assignees a where a.task_id = p_id
  on conflict (task_id, user_id) do nothing;
  if item.monthly_task_id is not null then
    insert into public.priced_task_merge_history(
      priced_task_id, source_monthly_task_id, target_monthly_task_id,
      source_snapshot, assignee_snapshot, priced_snapshot, merged_by
    ) values (
      p_id, source_task.id, p_monthly_id, to_jsonb(source_task),
      coalesce((select jsonb_agg(to_jsonb(a) order by a.assigned_at, a.user_id)
        from public.monthly_task_assignees a where a.task_id = source_task.id), '[]'::jsonb),
      to_jsonb(item), actor
    );
    update public.priced_tasks set monthly_task_id = null, created_monthly_by_claim = false where id = p_id;
    delete from public.monthly_tasks where id = source_task.id;
  end if;
  if existing.id is not null then
    update public.priced_tasks set active = false, monthly_task_id = null, updated_at = now()
    where id = existing.id;
  end if;
  update public.priced_tasks set monthly_task_id = p_monthly_id, created_monthly_by_claim = false, title = task.title,
    task_created_at = task.work_date::timestamp at time zone 'Asia/Ho_Chi_Minh', updated_at = now()
  where id = p_id;
  insert into public.priced_task_assignees(task_id, user_id, received_at)
  select p_id, a.user_id, a.assigned_at from public.monthly_task_assignees a
  where a.task_id = p_monthly_id on conflict (task_id, user_id) do nothing;
  update public.monthly_tasks set assignee_id =
    (select user_id from public.monthly_task_assignees where task_id = p_monthly_id
      order by assigned_at, user_id limit 1) where id = p_monthly_id;
end;
$$;

revoke all on function public.set_priced_task_claim(bigint, boolean) from public, anon;
revoke all on function public.save_priced_task(bigint, text, text, bigint, bigint, text, text, text, text, timestamptz) from public, anon;
revoke all on function public.set_priced_task_status(bigint, text) from public, anon;
revoke all on function public.set_monthly_task_priced(bigint, boolean) from public, anon;
revoke all on function public.link_priced_task(bigint, bigint) from public, anon;
grant execute on function public.set_priced_task_claim(bigint, boolean) to authenticated;
grant execute on function public.save_priced_task(bigint, text, text, bigint, bigint, text, text, text, text, timestamptz) to authenticated;
grant execute on function public.set_priced_task_status(bigint, text) to authenticated;
grant execute on function public.set_monthly_task_priced(bigint, boolean) to authenticated;
grant execute on function public.link_priced_task(bigint, bigint) to authenticated;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('priced-task-images', 'priced-task-images', false, 5242880,
  array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists priced_task_images_read on storage.objects;
create policy priced_task_images_read on storage.objects for select to authenticated
  using (bucket_id = 'priced-task-images' and public.monthly_tasks_active());
drop policy if exists priced_task_images_insert on storage.objects;
create policy priced_task_images_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'priced-task-images' and public.monthly_tasks_active() and public.drikapex_is_owner());

revoke all on function public.priced_task_is_minecraft(text) from public, anon, authenticated;
revoke all on function public.priced_task_sync_assignee() from public, anon, authenticated;
revoke all on function public.priced_task_guard_assignee() from public, anon, authenticated;
revoke all on function public.priced_task_auto_link() from public, anon, authenticated;

commit;
