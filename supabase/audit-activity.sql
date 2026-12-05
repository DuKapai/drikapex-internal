-- Professional activity log: presence (online/offline), login/logout with device, and row-level create/update/delete.
-- Reuses public.audit_logs and public.workspace_presence; apply after workspace-presence.sql and permission-control.sql.
begin;

alter table public.audit_logs
  add column if not exists device text,
  add column if not exists ip_address text,
  add column if not exists metadata jsonb;
create index if not exists audit_logs_created_idx on public.audit_logs (created_at desc);
create index if not exists audit_logs_user_idx on public.audit_logs (user_id, created_at desc);
create index if not exists audit_logs_action_idx on public.audit_logs (action, created_at desc);

alter table public.workspace_presence
  add column if not exists device text,
  add column if not exists online_logged boolean not null default false;

create or replace function public.audit_client_ip()
returns text language plpgsql stable
set search_path = pg_catalog, public
as $$
declare headers json;
begin
  headers := nullif(current_setting('request.headers', true), '')::json;
  return nullif(btrim(split_part(coalesce(headers->>'x-forwarded-for', headers->>'cf-connecting-ip', ''), ',', 1)), '');
exception when others then
  return null;
end $$;

create or replace function public.audit_write(
  p_user uuid, p_action text, p_module text, p_target_type text, p_target_id text,
  p_description text, p_device text default null, p_metadata jsonb default null, p_at timestamptz default now()
) returns void
language sql security definer
set search_path = pg_catalog, public
as $$
  insert into public.audit_logs (user_id, action, module, target_type, target_id, description, device, ip_address, metadata, created_at)
  values (p_user, p_action, p_module, p_target_type, p_target_id, p_description, left(p_device, 200), public.audit_client_ip(), p_metadata, p_at);
$$;
revoke all on function public.audit_write(uuid, text, text, text, text, text, text, jsonb, timestamptz) from public, anon, authenticated;

-- Login / logout from the browser (only for the caller's own account).
create or replace function public.log_auth_event(p_action text, p_device text)
returns void
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare actor uuid := auth.uid();
begin
  if actor is null or p_action not in ('LOGIN', 'LOGOUT') then return; end if;
  perform public.audit_write(actor, p_action, 'AUTH', 'SESSION', actor::text,
    case p_action when 'LOGIN' then 'Đăng nhập' else 'Đăng xuất' end, p_device);
end $$;
revoke all on function public.log_auth_event(text, text) from public, anon;
grant execute on function public.log_auth_event(text, text) to authenticated;

-- Presence now records ONLINE / OFFLINE transitions and the device used.
drop function if exists public.touch_workspace_presence(uuid);
create or replace function public.touch_workspace_presence(p_client_id uuid, p_device text default null)
returns table(user_id uuid, display_name text, username text, avatar_url text)
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  actor uuid := auth.uid();
  was_live boolean;
begin
  if actor is null or p_client_id is null or not public.monthly_tasks_active()
    or not public.drikapex_has_permission('workspace.presence') then
    raise exception 'Active authenticated account required' using errcode = '42501';
  end if;

  -- Sessions that stopped heartbeating (closed tab, lost network) become OFFLINE at their last heartbeat.
  with stale as (
    update public.workspace_presence p set online_logged = false
    where p.online_logged and p.seen_at < now() - interval '90 seconds'
    returning p.user_id as uid, p.seen_at, p.device
  )
  insert into public.audit_logs (user_id, action, module, target_type, target_id, description, device, created_at)
  select s.uid, 'OFFLINE', 'PRESENCE', 'SESSION', s.uid::text, 'Mất kết nối', left(s.device, 200), s.seen_at
  from (select distinct on (uid) * from stale order by uid, seen_at desc) s
  where not exists (
    select 1 from public.workspace_presence l
    where l.user_id = s.uid and l.seen_at > now() - interval '90 seconds'
  );
  delete from public.workspace_presence where seen_at < now() - interval '1 day';

  select exists (
    select 1 from public.workspace_presence l
    where l.user_id = actor and l.online_logged and l.seen_at > now() - interval '90 seconds'
  ) into was_live;

  insert into public.workspace_presence as presence (user_id, client_id, seen_at, device, online_logged)
  values (actor, p_client_id, now(), p_device, true)
  on conflict on constraint workspace_presence_pkey do update
    set seen_at = excluded.seen_at, device = coalesce(excluded.device, presence.device), online_logged = true;

  if not was_live then
    perform public.audit_write(actor, 'ONLINE', 'PRESENCE', 'SESSION', actor::text, 'Bắt đầu trực tuyến', p_device);
  end if;

  return query
    select distinct profile.id, profile.display_name::text, profile.username::text, employee.avatar_url::text
    from public.workspace_presence presence
    join public.profiles profile on profile.id = presence.user_id and profile.status = 'ACTIVE'
    left join public.employees employee on employee.id = profile.employee_id
    where presence.seen_at > now() - interval '90 seconds'
      and exists (select 1 from public.user_roles ur where ur.user_id = presence.user_id);
end;
$$;

create or replace function public.leave_workspace_presence(p_client_id uuid)
returns void
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare actor uuid := auth.uid(); gone_device text;
begin
  if actor is null then return; end if;
  delete from public.workspace_presence
  where user_id = actor and client_id = p_client_id and online_logged
  returning device into gone_device;
  if found and not exists (
    select 1 from public.workspace_presence l
    where l.user_id = actor and l.seen_at > now() - interval '90 seconds'
  ) then
    perform public.audit_write(actor, 'OFFLINE', 'PRESENCE', 'SESSION', actor::text, 'Thoát trực tuyến', gone_device);
  end if;
  delete from public.workspace_presence where user_id = actor and client_id = p_client_id;
end $$;

revoke all on function public.touch_workspace_presence(uuid, text) from public, anon, authenticated;
revoke all on function public.leave_workspace_presence(uuid) from public, anon, authenticated;
grant execute on function public.touch_workspace_presence(uuid, text) to authenticated;
grant execute on function public.leave_workspace_presence(uuid) to authenticated;

-- Generic row trigger: CREATE / UPDATE / DELETE with the changed fields kept in metadata.
-- TG_ARGV[0] = module label, TG_ARGV[1] = noun used in the description.
create or replace function public.audit_row_change()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  actor uuid := auth.uid();
  new_row jsonb;
  old_row jsonb;
  src jsonb;
  changes jsonb := '{}'::jsonb;
  col text;
  verb text;
  label text;
  hidden text[] := array['updated_at', 'imported_at', 'description_image', 'result_image', 'avatar_url', 'password'];
begin
  if actor is null then return case tg_op when 'DELETE' then old else new end; end if;
  if tg_op <> 'INSERT' then old_row := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then new_row := to_jsonb(new); end if;
  src := coalesce(new_row, old_row);

  if tg_op = 'UPDATE' then
    for col in select key from jsonb_each(new_row) loop
      if col = any(hidden) then
        if new_row->col is distinct from old_row->col and col <> 'updated_at' and col <> 'imported_at' then
          changes := changes || jsonb_build_object(col, jsonb_build_object('changed', true));
        end if;
      elsif new_row->col is distinct from old_row->col then
        changes := changes || jsonb_build_object(col, jsonb_build_object(
          'old', left(old_row->>col, 200), 'new', left(new_row->>col, 200)));
      end if;
    end loop;
    if changes = '{}'::jsonb then return new; end if;
  end if;

  verb := case tg_op when 'INSERT' then 'Thêm' when 'UPDATE' then 'Sửa' else 'Xóa' end;
  label := coalesce(src->>'title', src->>'full_name', src->>'name', src->>'username', src->>'document_code', '');
  perform public.audit_write(
    actor, tg_op, upper(tg_argv[0]), tg_table_name, src->>'id',
    format('%s %s #%s%s', verb, tg_argv[1], coalesce(src->>'id', '?'), case when label = '' then '' else ' «' || left(label, 120) || '»' end),
    null,
    case tg_op when 'UPDATE' then jsonb_build_object('changes', changes) else null end
  );
  return case tg_op when 'DELETE' then old else new end;
end $$;
revoke all on function public.audit_row_change() from public, anon, authenticated;

do $$
declare spec record;
begin
  for spec in select * from (values
    ('monthly_tasks', 'Công việc tháng', 'công việc tháng'),
    ('priced_tasks', 'Nhiệm vụ định giá', 'nhiệm vụ định giá'),
    ('employees', 'Nhân sự', 'nhân sự'),
    ('documents', 'Văn bản', 'văn bản')
  ) as t(tbl, module_label, noun) loop
    if to_regclass('public.' || spec.tbl) is not null then
      execute format('drop trigger if exists audit_row_change on public.%I', spec.tbl);
      execute format(
        'create trigger audit_row_change after insert or update or delete on public.%I for each row execute function public.audit_row_change(%L, %L)',
        spec.tbl, spec.module_label, spec.noun);
    end if;
  end loop;
end $$;

commit;
