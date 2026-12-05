"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  auditGroupOf, loadAuditPage, loadAuditPeople,
  type AuditEntry, type AuditGroup, type AuditPage, type AuditQuery,
} from "@/supabase/audit-api";
import "./audit-log.css";

const pageSize = 25;
const groups: { id: AuditGroup; label: string }[] = [
  { id: "all", label: "Tất cả" }, { id: "presence", label: "Trực tuyến" }, { id: "auth", label: "Đăng nhập" },
  { id: "create", label: "Thêm" }, { id: "update", label: "Sửa" }, { id: "delete", label: "Xóa" }, { id: "other", label: "Khác" },
];
const badge: Record<string, { label: string; tone: string }> = {
  ONLINE: { label: "Trực tuyến", tone: "online" }, OFFLINE: { label: "Ngoại tuyến", tone: "offline" },
  LOGIN: { label: "Đăng nhập", tone: "login" }, LOGOUT: { label: "Đăng xuất", tone: "offline" },
  INSERT: { label: "Thêm", tone: "create" }, UPDATE: { label: "Sửa", tone: "update" }, DELETE: { label: "Xóa", tone: "delete" },
};
const fieldLabels: Record<string, string> = {
  title: "Tiêu đề", status: "Trạng thái", priority: "Mức ưu tiên", note: "Ghi chú", work_date: "Ngày", assignee_id: "Người phụ trách",
  task_type: "Loại task", price_min: "Giá thấp nhất", price_max: "Giá cao nhất", expected_result: "Kết quả mong đợi", last_revision: "Chỉnh sửa gần nhất",
  report_month: "Tháng báo cáo", approved_at: "Ngày duyệt", paid_at: "Ngày thanh toán", description_image: "Ảnh mô tả", result_image: "Ảnh kết quả",
  full_name: "Họ tên", position: "Chức vụ", email: "Email", game_name: "Tên trong game", active: "Đang dùng",
};

function actionBadge(action: string) {
  return badge[action] ?? { label: action.replaceAll("_", " ").toLowerCase(), tone: "other" };
}

function formatTime(value: string) {
  const date = new Date(value);
  return { day: date.toLocaleDateString("vi-VN"), time: date.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) };
}

function Changes({ entry }: { entry: AuditEntry }) {
  const rows = Object.entries(entry.metadata?.changes ?? {});
  if (!rows.length) return null;
  return (
    <ul className="audit__changes">
      {rows.map(([field, change]) => (
        <li key={field}>
          <strong>{fieldLabels[field] ?? field}</strong>
          {change.changed ? <span>đã thay đổi</span> : <span><del>{change.old || "(trống)"}</del> → <ins>{change.new || "(trống)"}</ins></span>}
        </li>
      ))}
    </ul>
  );
}

export default function AuditLog() {
  const [filters, setFilters] = useState<Omit<AuditQuery, "page" | "pageSize">>({ group: "all", userId: "", search: "", from: "", to: "" });
  const [searchText, setSearchText] = useState("");
  const [page, setPage] = useState(0);
  const [data, setData] = useState<AuditPage | null>(null);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const sequence = useRef(0);

  useEffect(() => { void loadAuditPeople().then(setPeople).catch(() => setPeople([])); }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { setFilters((value) => value.search === searchText ? value : { ...value, search: searchText }); setPage(0); }, 350);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const fetchPage = useCallback(async () => {
    const current = ++sequence.current;
    setLoading(true);
    try {
      const result = await loadAuditPage({ ...filters, page, pageSize });
      if (current !== sequence.current) return;
      setData(result);
      setError("");
    } catch (cause) {
      if (current === sequence.current) setError(cause instanceof Error ? cause.message : "Không thể tải nhật ký.");
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, [filters, page]);

  useEffect(() => {
    const first = window.setTimeout(() => void fetchPage(), 0);
    const timer = window.setInterval(() => void fetchPage(), 30000);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, [fetchPage, revision]);

  const change = (patch: Partial<typeof filters>) => { setFilters((value) => ({ ...value, ...patch })); setPage(0); };
  const pages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;
  const filtered = filters.group !== "all" || filters.userId || filters.from || filters.to || searchText;

  return (
    <section className="audit">
      <div className="audit__head">
        <div>
          <span className="eyebrow">audit.view</span>
          <h2>Nhật ký hoạt động{data ? ` · ${data.total.toLocaleString("vi-VN")}` : ""}</h2>
          <p>Theo dõi trực tuyến/ngoại tuyến, đăng nhập theo thiết bị, và mọi thao tác thêm – sửa – xóa. Tự làm mới mỗi 30 giây.</p>
        </div>
        <button className="button button--secondary" disabled={loading} onClick={() => setRevision((value) => value + 1)} type="button">{loading ? "Đang tải…" : "Tải lại"}</button>
      </div>

      <div className="audit__tabs" role="group" aria-label="Loại hoạt động">
        {groups.map((group) => (
          <button aria-pressed={filters.group === group.id} key={group.id} onClick={() => change({ group: group.id })} type="button">{group.label}</button>
        ))}
      </div>

      <div className="audit__filters">
        <input aria-label="Tìm kiếm" placeholder="Tìm theo nội dung, module…" type="search" value={searchText} onChange={(event) => setSearchText(event.target.value)} />
        <select aria-label="Tài khoản" value={filters.userId} onChange={(event) => change({ userId: event.target.value })}>
          <option value="">Mọi tài khoản</option>
          {people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
        <input aria-label="Từ ngày" type="date" value={filters.from} onChange={(event) => change({ from: event.target.value })} />
        <input aria-label="Đến ngày" type="date" value={filters.to} onChange={(event) => change({ to: event.target.value })} />
        {filtered && <button className="text-button" onClick={() => { setSearchText(""); change({ group: "all", userId: "", search: "", from: "", to: "" }); }} type="button">Xóa lọc</button>}
      </div>

      {data && !data.enhanced && <p className="inline-message" role="status">Chưa chạy <code>supabase/audit-activity.sql</code>: chưa có nhật ký trực tuyến, thiết bị và thêm/sửa/xóa.</p>}
      {error && <p className="inline-message" role="alert">{error}</p>}
      {!error && !loading && data && !data.entries.length && <p className="audit__empty">Không có hoạt động nào khớp bộ lọc.</p>}

      {!!data?.entries.length && (
        <div className="audit__table-wrap">
          <table className="audit__table">
            <thead><tr><th>Thời gian</th><th>Tài khoản</th><th>Hoạt động</th><th>Nội dung</th><th>Thiết bị</th></tr></thead>
            <tbody>
              {data.entries.map((entry) => {
                const kind = actionBadge(entry.action);
                const when = formatTime(entry.created_at);
                const hasChanges = !!entry.metadata?.changes && Object.keys(entry.metadata.changes).length > 0;
                return (
                  <Fragment key={entry.id}>
                    <tr className={`audit__row audit__row--${auditGroupOf(entry.action)}`}>
                      <td data-label="Thời gian"><span className="audit__day">{when.day}</span><small>{when.time}</small></td>
                      <td data-label="Tài khoản"><strong>{entry.actor_name}</strong></td>
                      <td data-label="Hoạt động"><span className={`audit__badge audit__badge--${kind.tone}`}>{kind.label}</span></td>
                      <td data-label="Nội dung">
                        <span>{entry.description ?? "—"}</span>
                        {entry.module && <small className="audit__module">{entry.module}</small>}
                        {hasChanges && <button className="text-button" aria-expanded={open === entry.id} onClick={() => setOpen(open === entry.id ? null : entry.id)} type="button">{open === entry.id ? "Ẩn chi tiết" : "Chi tiết thay đổi"}</button>}
                      </td>
                      <td data-label="Thiết bị">{entry.device ? <span>{entry.device}</span> : <span className="audit__none">—</span>}{entry.ip_address && <small>IP {entry.ip_address}</small>}</td>
                    </tr>
                    {open === entry.id && <tr className="audit__detail"><td colSpan={5}><Changes entry={entry} /></td></tr>}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="audit__pager">
        <button className="button button--secondary" disabled={page === 0 || loading} onClick={() => setPage((value) => value - 1)} type="button">‹ Trước</button>
        <span>Trang {page + 1} / {pages}</span>
        <button className="button button--secondary" disabled={page + 1 >= pages || loading} onClick={() => setPage((value) => value + 1)} type="button">Sau ›</button>
      </div>
    </section>
  );
}
