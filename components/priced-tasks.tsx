"use client";

import Image from "next/image";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import DatePicker from "@/components/date-picker";
import { confirmAction } from "@/components/confirm-dialog";
import { loadTaskPeople, type TaskPerson } from "@/supabase/monthly-tasks-api";
import { emptyPricedFilters, isPricedTaskOnPage, matchesPricedTaskFilters, matchesPricedTaskMonth, pricedTaskCode, pricedTaskTotals, similarPricedTasks, type PricedTaskPage } from "@/lib/priced-task-filters";
import {
  approvePricedTask, getPricedImageUrls, loadPricedMergeHistory, loadPricedTaskMonths, loadPricedTasks, payPricedTask, savePricedTask, setPricedAssignee, setPricedClaim,
  setPricedImage, setMonthlyPriced, setPricedStatus, uploadPricedImage, type PricedAssignee, type PricedTask,
  type PricedMergeHistory, type PricedTaskInput, type PricedTaskMonth, type PricedTaskStatus, type PricedTaskType,
} from "@/supabase/priced-tasks-api";
import "./priced-tasks.css";

const figmaUrl = "https://www.figma.com/board/Kdt1uYj0PhCekHR3XfS0MQ/FDG-Server?node-id=724-1859";
const statusNames: Record<PricedTaskStatus, string> = {
  open: "Đang treo", approved: "Đã duyệt · Chưa thanh toán", paid: "Đã thanh toán",
};
type Draft = {
  title: string; type: PricedTaskType; price: string; expected: string;
  revision: string; descriptionImage: string | null; resultImage: string | null; updatedAt: string | null; figmaUrl: string;
};
const emptyDraft: Draft = {
  title: "", type: null, price: "", expected: "", revision: "",
  descriptionImage: null, resultImage: null, updatedAt: null, figmaUrl: "",
};

function currentMonth(): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}`;
}

function dateLabel(value: string | null): string {
  if (!value) return "Không rõ";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Không rõ" : date.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
}

function priceLabel(row: PricedTask): string {
  if (row.price_amount === null) return "Chưa định giá";
  return `${row.price_amount.toLocaleString("vi-VN")} đ`;
}

function makeDraft(row: PricedTask): Draft {
  return {
    title: row.title, type: row.task_type, price: row.price_amount?.toString() ?? "",
    expected: row.expected_result ?? "",
    revision: row.last_revision ?? "", descriptionImage: row.description_image, resultImage: row.result_image,
    updatedAt: row.updated_at, figmaUrl: row.figma_url ?? "",
  };
}

export default function PricedTasks({ userId, owner, onDirtyChange }: {
  userId: string; owner: boolean; onDirtyChange: (dirty: boolean) => void;
}) {
  const [rows, setRows] = useState<PricedTask[]>([]);
  const [assignees, setAssignees] = useState<PricedAssignee[]>([]);
  const [history, setHistory] = useState<PricedMergeHistory[]>([]);
  const [taskMonths, setTaskMonths] = useState<PricedTaskMonth[]>([]);
  const [people, setPeople] = useState<TaskPerson[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [imageError, setImageError] = useState("");
  const [viewer, setViewer] = useState<{ url: string; title: string } | null>(null);
  const [openRows, setOpenRows] = useState<Set<number>>(() => new Set());
  const [pageSize, setPageSize] = useState(20);
  const [pager, setPager] = useState({ key: "", index: 0 });

  useEffect(() => {
    if (!viewer) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setViewer(null); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [viewer]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [unlockedPaidPrice, setUnlockedPaidPrice] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [figmaFilters, setFigmaFilters] = useState(emptyPricedFilters);
  const [monthlyFilters, setMonthlyFilters] = useState(emptyPricedFilters);
  const [filterMonth, setFilterMonth] = useState(currentMonth);
  const [filterDate, setFilterDate] = useState("");
  const [page, setPage] = useState<PricedTaskPage>("figma");
  const filters = page === "figma" ? figmaFilters : monthlyFilters;
  const setFilters = page === "figma" ? setFigmaFilters : setMonthlyFilters;

  useEffect(() => {
    const dirty = editing !== null;
    onDirtyChange(dirty);
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [editing, onDirtyChange]);

  const refresh = useCallback(async () => {
    try {
      const [result, roster, mergeHistory, months] = await Promise.all([
        loadPricedTasks(), loadTaskPeople(), owner ? loadPricedMergeHistory() : Promise.resolve([]), loadPricedTaskMonths(),
      ]);
      setRows(result.rows);
      setAssignees(result.assignees);
      setPeople(roster);
      setHistory(mergeHistory);
      setTaskMonths(months);
      setError("");
      try {
        const paths = Array.from(new Set(result.rows.flatMap((row) =>
          [row.description_image, row.result_image].filter((path): path is string => !!path))));
        setUrls(await getPricedImageUrls(paths));
        setImageError("");
      } catch (cause) {
        setUrls({});
        setImageError(cause instanceof Error ? cause.message : "Không thể tải ảnh.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Không thể tải danh sách task.");
    } finally {
      setLoading(false);
    }
  }, [owner]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  useEffect(() => {
    if (editing !== null || busy) return;
    const timer = window.setInterval(() => void refresh(), 10000);
    return () => window.clearInterval(timer);
  }, [busy, editing, refresh]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Không thể lưu thay đổi.");
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const price = draft.price === "" ? null : Number(draft.price);
    if (!draft.title.trim() || (price !== null && (!Number.isSafeInteger(price) || price < 0))) {
      setError("Nhập tên task và giá là số nguyên không âm hợp lệ.");
      return;
    }
    const input: PricedTaskInput = {
      title: draft.title.trim(), task_type: draft.type, price_amount: price,
      expected_result: draft.expected.trim() || null, last_revision: draft.revision.trim() || null,
      description_image: draft.descriptionImage, result_image: draft.resultImage,
      figma_url: draft.figmaUrl.trim() || null,
    };
    const similar = similarPricedTasks(draft.title, rows, typeof editing === "number" ? editing : null);
    if (similar.length && !await confirmAction({
      title: "Có thể trùng task", confirmLabel: "Vẫn lưu", subject: similar.map((row) => `${pricedTaskCode(row.id)} · ${row.title}`).join("\n"),
      message: "Có task có nội dung gần giống. Kiểm tra trùng trước khi định giá.",
    })) return;
    await run(async () => {
      await savePricedTask(editing === "new" ? null : editing, input, draft.updatedAt, editing === unlockedPaidPrice && editing !== null);
      setEditing(null);
      setUnlockedPaidPrice(null);
    });
  }

  async function approve(row: PricedTask) {
    const taskMonth = taskMonths.find((item) => item.priced_task_id === row.id);
    if (row.status === "open" && taskMonth?.in_progress &&
      !await confirmAction({
        title: "Công việc đang thực hiện", confirmLabel: "Vẫn tiếp tục",
        message: "Công việc tháng vẫn đang thực hiện. Hãy kiểm tra đã hoàn thành trước khi duyệt.",
      })) return;
    if (row.price_amount === null) {
      setError("Hãy nhập giá của task trước khi duyệt.");
      return;
    }
    if (!await confirmAction({
      title: "Duyệt hoàn thành?", confirmLabel: "Duyệt", subject: `${pricedTaskCode(row.id)} · ${row.title}`,
      message: `Xác nhận task đã hoàn thành và duyệt giá ${row.price_amount.toLocaleString("vi-VN")} đ.`,
    })) return;
    void run(() => approvePricedTask(row.id, row.updated_at));
  }

  async function upload(file: File | undefined, field: "descriptionImage" | "resultImage") {
    if (!file || busy) return;
    setBusy(true);
    setError("");
    try {
      const path = await uploadPricedImage(file, userId);
      setDraft((current) => ({ ...current, [field]: path }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Không thể tải ảnh lên.");
    } finally {
      setBusy(false);
    }
  }

  function uploadForTask(row: PricedTask, file: File | undefined, field: "description" | "result") {
    if (!file) return;
    void run(async () => {
      const path = await uploadPricedImage(file, userId);
      await setPricedImage(row.id, field, path, field === "description" ? row.description_image : row.result_image);
    });
  }

  const pageRows = rows.filter((row) => isPricedTaskOnPage(row, page));
  const monthsByTask = new Map(taskMonths.map((item) => [item.priced_task_id, item]));
  const filteredRows = pageRows.filter((row) => {
    const taskMonth = monthsByTask.get(row.id);
    return matchesPricedTaskFilters(row, assignees, people, userId, filters)
      && (page !== "monthly" || matchesPricedTaskMonth(taskMonth, filterMonth, filterDate));
  });
  const filteredIds = new Set(filteredRows.map((row) => row.id));
  const matchedRows = pageRows.filter((row) => filteredIds.has(row.id) || row.id === editing);
  const listKey = JSON.stringify([page, filters, filterMonth, filterDate, pageSize]);
  const pageCount = Math.max(1, Math.ceil(matchedRows.length / pageSize));
  const pageNumber = Math.min(pager.key === listKey ? pager.index : 0, pageCount - 1);
  const visibleRows = matchedRows.slice(pageNumber * pageSize, (pageNumber + 1) * pageSize);
  const goToPage = (index: number) => setPager({ key: listKey, index });
  const activeFilters = Object.values(filters).filter((value) => value.trim()).length
    + (page === "monthly" ? Number(!!filterMonth) + Number(!!filterDate) : 0);
  const suggestions = similarPricedTasks(draft.title, rows, typeof editing === "number" ? editing : null);
  const editingRow = typeof editing === "number" ? rows.find((row) => row.id === editing) : undefined;
  const totals = pricedTaskTotals(rows);
  const money = (value: number) => `${value.toLocaleString("vi-VN")} đ`;

  const editor = editing !== null && <form className="priced__editor" onSubmit={(event) => void save(event)}>
    <h2>{editing === "new" ? "Tạo task treo giá" : "Sửa task treo giá"}</h2>
    <label>Nội dung task<textarea required maxLength={2000} value={draft.title}
      onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
    {suggestions.length > 0 && <p className="inline-message">Có thể trùng: {suggestions.map((row) => `${pricedTaskCode(row.id)} · ${row.title}`).join("; ")}. Hãy kiểm tra trước khi tạo hoặc định giá.</p>}
    <div className="priced__editor-grid">
      <label>Loại task<select value={draft.type ?? ""} onChange={(event) => {
        const value = event.target.value;
        setDraft({ ...draft, type: value === "technology" || value === "design" ? value : null });
      }}><option value="">Chưa phân loại</option><option value="technology">Công nghệ</option><option value="design">Thiết kế</option></select></label>
      <label>Giá task (đ)<input type="number" min="0" step="1" value={draft.price} disabled={editingRow?.status === "paid" && unlockedPaidPrice !== editingRow.id}
        onChange={(event) => setDraft({ ...draft, price: event.target.value })} /></label>
      <label>Kết quả mong muốn<textarea value={draft.expected}
        onChange={(event) => setDraft({ ...draft, expected: event.target.value })} /></label>
      <label>Sửa lần cuối<textarea value={draft.revision}
        onChange={(event) => setDraft({ ...draft, revision: event.target.value })} /></label>
      <label>Liên kết sơ đồ Figma<input type="url" value={draft.figmaUrl} placeholder="https://www.figma.com/..."
        onChange={(event) => setDraft({ ...draft, figmaUrl: event.target.value })} /></label>
      <label>Ảnh mô tả<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
        onChange={(event) => void upload(event.target.files?.[0], "descriptionImage")} />
        <small>{draft.descriptionImage ? "Đã chọn ảnh" : "Chưa có ảnh"}</small></label>
      <label>Ảnh kết quả<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
        onChange={(event) => void upload(event.target.files?.[0], "resultImage")} />
        <small>{draft.resultImage ? "Đã chọn ảnh" : "Chưa có ảnh"}</small></label>
    </div>
    {editingRow?.status === "paid" && <small>{unlockedPaidPrice === editingRow.id
      ? "Đang mở sửa giá. Ngày và trạng thái thanh toán được giữ nguyên; thay đổi được lưu vào lịch sử."
      : "Giá đã khóa sau thanh toán. Dùng nút Mở sửa giá nếu cần điều chỉnh."}</small>}
    <div className="priced__actions">
      <button className="button button--primary" disabled={busy}>Lưu task</button>
      <button className="button" type="button" disabled={busy} onClick={() => { setEditing(null); setUnlockedPaidPrice(null); }}>Hủy</button>
    </div>
  </form>;

  return <section className="priced">
    <header className="priced__header">
      <div><span className="eyebrow">WORKSPACE · NHIỆM VỤ ĐỊNH GIÁ</span><h1>Nhiệm vụ định giá</h1>
        <p>{owner ? "Giao việc, duyệt giá và theo dõi thanh toán ở cùng một nơi." : "Xem nhiệm vụ và nhận việc; Người sáng lập quản lý giá và thanh toán."}</p></div>
      <div className="priced__actions">
        <a className="button" href={figmaUrl} target="_blank" rel="noopener noreferrer">Mở bảng Figma ↗</a>
        {owner && <button className="button button--primary" type="button" disabled={busy || editing !== null}
          onClick={() => { setPage("figma"); setDraft(emptyDraft); setEditing("new"); }}>＋ Tạo task</button>}
      </div>
    </header>
    <p className="priced__legend"><span>■ Công nghệ</span><span>■ Thiết kế</span><span>Đã duyệt: xanh lá</span><span>Đã thanh toán: mờ</span></p>
    <details className="priced__guide">
      <summary>Hướng dẫn nhanh: hai cách xem, một nhiệm vụ</summary>
      <ol>
        <li><strong>Nhiệm vụ Figma:</strong> xem các nhiệm vụ từ Figma hoặc tạo trực tiếp.</li>
        <li><strong>Theo Công việc tháng:</strong> xem nhiệm vụ đã có công việc tháng, lọc theo tháng và ngày làm.</li>
        <li><strong>Cùng mã NV là cùng một nhiệm vụ:</strong> hai cách xem dùng chung người đảm nhiệm, giá và trạng thái thanh toán. Mã khác nhau có thể là bản ghi trùng, cần kiểm tra thủ công.</li>
      </ol>
      <p>Khi giao hoặc nhận một nhiệm vụ chưa liên kết, hệ thống tự tạo công việc tháng. Chỉ cần kết nối thủ công nếu cùng công việc đã được ghi ở đó trước.</p>
      <p>Mỗi task có một giá do Người sáng lập nhập. Khi hoàn thành thì duyệt; sau khi trả tiền mới xác nhận thanh toán.</p>
      <p>Figma và Excel bên ngoài không tự đồng bộ với dashboard. Hãy ghi mã NV vào đó để dễ đối chiếu.</p>
    </details>
    {owner && !loading && <section className="priced__summary" aria-label="Tổng quan định giá">
      <strong>Tổng quan tất cả nhiệm vụ</strong>
      {totals ? <>
      <span>Đang treo: {money(totals.open)} · {totals.unpriced} chưa định giá</span>
      <span>Đã duyệt, chưa trả: {money(totals.approved)} · {totals.approvedUnknown} chưa xác nhận giá</span>
      <span>Đã thanh toán: {money(totals.paid)} · {totals.paidUnknown} chưa rõ giá</span>
      </> : <span role="alert">Không thể tính tổng tiền vì số liệu vượt giới hạn an toàn.</span>}
      <small>Mỗi mã chỉ tính một lần trên hai trang. Các bản ghi riêng có thể trùng cần dung0001 đối chiếu; chưa tính chi phí khác hoặc lợi nhuận.</small>
    </section>}
    <div className="priced__toolbar">
      <nav className="priced__pages" aria-label="Danh sách nhiệm vụ định giá">
        <button type="button" aria-pressed={page === "figma"} disabled={editing !== null || busy}
          onClick={() => setPage("figma")}>Nhiệm vụ Figma {!loading && `(${rows.filter((row) => isPricedTaskOnPage(row, "figma")).length})`}</button>
        <button type="button" aria-pressed={page === "monthly"} disabled={editing !== null || busy}
          onClick={() => setPage("monthly")}>Theo Công việc tháng {!loading && `(${rows.filter((row) => isPricedTaskOnPage(row, "monthly")).length})`}</button>
      </nav>
      {editing !== null && <small className="priced__page-hint">Hoàn tất hoặc hủy thao tác trước khi chuyển trang.</small>}
    <details className="priced__filters">
      <summary>Bộ lọc và tìm kiếm{activeFilters > 0 && ` · ${activeFilters} đang dùng`}
        {!loading && ` · ${filteredRows.length}/${pageRows.length} task`}</summary>
      <div className="priced__filter-content">
        <div className="priced__filter-fields">
          <label>Tìm kiếm<input type="search" value={filters.search} placeholder="Nội dung, kết quả, người nhận..."
            onChange={(event) => setFilters({ ...filters, search: event.target.value })} /></label>
          <label>Trạng thái<select value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
            <option value="">Tất cả</option><option value="open">Đang treo</option>
            <option value="approved">Đã duyệt · Chưa thanh toán</option><option value="paid">Đã thanh toán</option>
          </select></label>
          <label>Loại task<select value={filters.type} onChange={(event) => setFilters({ ...filters, type: event.target.value })}>
            <option value="">Tất cả</option><option value="technology">Công nghệ</option>
            <option value="design">Thiết kế</option><option value="unknown">Chưa phân loại</option>
          </select></label>
          <label>Người nhận<select value={filters.assignee} onChange={(event) => setFilters({ ...filters, assignee: event.target.value })}>
            <option value="">Tất cả</option><option value="mine">Task của tôi</option>
            <option value="unassigned">Chưa có người nhận</option>
            {people.map((person) => <option value={person.id} key={person.id}>{person.display_name || person.username}</option>)}
          </select></label>
          <label>Định giá<select value={filters.price} onChange={(event) => setFilters({ ...filters, price: event.target.value })}>
            <option value="">Tất cả</option><option value="priced">Đã định giá</option><option value="unpriced">Chưa định giá</option>
          </select></label>
          {page === "monthly" && <>
            <div className="priced__filter-date"><span>Tháng báo cáo</span><DatePicker kind="month" label="Lọc tháng báo cáo" value={filterMonth} onChange={setFilterMonth} clearable /></div>
            <div className="priced__filter-date"><span>Ngày làm</span><DatePicker kind="date" label="Lọc ngày làm" value={filterDate} onChange={setFilterDate} /></div>
          </>}
        </div>
        <div className="priced__filter-footer">
          <small aria-live="polite">{!loading && `${filteredRows.length}/${pageRows.length} task phù hợp`}
            {matchedRows.length > filteredRows.length && " · Task đang sửa hoặc liên kết vẫn được hiển thị"}</small>
          <button type="button" className="button" disabled={!activeFilters} onClick={() => {
            setFilters(emptyPricedFilters);
            if (page === "monthly") { setFilterMonth(""); setFilterDate(""); }
          }}>Xóa bộ lọc</button>
        </div>
      </div>
    </details>
    </div>
    <p className="priced__page-description">{page === "figma"
      ? "Xem nhiệm vụ từ Figma và nhiệm vụ tạo trực tiếp. Khi có công việc tháng, cùng mã NV có thể xuất hiện ở cả hai cách xem."
      : "Xem các nhiệm vụ đã có công việc tháng. Cùng mã NV ở hai cách xem là một nhiệm vụ, không phải hai khoản thanh toán."}</p>
    {error && <p className="inline-message" role="alert">{error}</p>}
    {imageError && <p className="inline-message" role="alert">{imageError}</p>}
    {viewer && <div className="priced__lightbox" role="dialog" aria-modal="true" aria-label={viewer.title}
      onClick={() => setViewer(null)}>
      <figure onClick={(event) => event.stopPropagation()}>
        <figcaption><span>{viewer.title}</span>
          <button type="button" className="button" autoFocus onClick={() => setViewer(null)}>✕ Đóng</button></figcaption>
        <Image src={viewer.url} width={1600} height={1000} alt={viewer.title} unoptimized />
      </figure>
    </div>}
    {page === "monthly" && pageRows.some((row) => !monthsByTask.has(row.id)) &&
      <p className="inline-message" role="alert">Một số task chưa tải được tháng liên kết; bộ lọc tháng có thể chưa đầy đủ. Hãy đợi dữ liệu cập nhật.</p>}
    {editing === "new" && editor}
    {loading && <p>Đang tải task...</p>}
    {!loading && !error && pageRows.length === 0 && <p>Chưa có task trong trang này.</p>}
    {!loading && !error && pageRows.length > 0 && filteredRows.length === 0 && <p>Không có task khớp bộ lọc.</p>}
    <div className="priced__list">
      {visibleRows.map((row) => {
        const taskAssignees = assignees.filter((person) => person.task_id === row.id);
        const claimed = taskAssignees.some((person) => person.user_id === userId);
        const taskMonth = monthsByTask.get(row.id);
        const possibleDuplicates = similarPricedTasks(row.title, rows, row.id);
        const open = openRows.has(row.id) || editing === row.id;
        const names = taskAssignees.map((person) => {
          const profile = people.find((candidate) => candidate.id === person.user_id);
          return profile?.display_name || profile?.username || "Tài khoản không còn hoạt động";
        }).join(", ");
        return <article className={`priced__card priced__card--${row.status} priced__card--${row.task_type ?? "unknown"}`} key={row.id}>
          <div className="priced__row">
            <span className="priced__code">{pricedTaskCode(row.id)}</span>
            <h2 className="priced__title">{row.title}</h2>
            <span className="priced__type">{row.task_type === "technology" ? "Công nghệ" : row.task_type === "design" ? "Thiết kế" : "Chưa phân loại"}</span>
            <span className="priced__status">{statusNames[row.status]}</span>
            <span className="priced__people" title={names}>{names || "Chưa có người nhận"}</span>
            <strong className="priced__price">{priceLabel(row)}</strong>
            <button type="button" className="button" aria-expanded={open} disabled={editing === row.id}
              onClick={() => setOpenRows((current) => {
                const next = new Set(current);
                if (!next.delete(row.id)) next.add(row.id);
                return next;
              })}>{open ? "Thu gọn" : "Chi tiết"}</button>
          </div>
          {open && <div className="priced__body">
          {row.price_amount === null && row.price_min !== null && row.price_max !== null && row.price_min !== row.price_max &&
            <p className="inline-message">Giá cũ ghi khoảng {money(row.price_min)} – {money(row.price_max)}; dung0001 cần nhập một giá cụ thể.</p>}
          <p className="priced__connection">{row.monthly_task_id
            ? <>{isPricedTaskOnPage(row, "figma")
              ? "Đã có trong Công việc tháng · Cùng mã NV, cùng giá và thanh toán ở hai cách xem."
              : "Đã kết nối với Công việc tháng."} <span>#{row.monthly_task_id}</span></>
            : "Chưa có công việc tháng · Khi task đang treo, thêm người nhận hoặc giao việc sẽ tự tạo công việc tháng."}</p>
          {owner && possibleDuplicates.length > 0 && <p className="inline-message">Có thể trùng: {possibleDuplicates.map((item) => `${pricedTaskCode(item.id)} · ${item.title}`).join("; ")}. Tổng quan vẫn tính từng mã; cần đối chiếu trước khi thanh toán.</p>}
          {taskMonth?.in_progress && row.status !== "open" && <p className="inline-message">Công việc tháng vẫn đang thực hiện nhưng task định giá đã duyệt hoặc thanh toán. Cần đối chiếu trạng thái; không tự tạo khoản thanh toán mới.</p>}
          <div className="priced__details">
            <div><strong>Người đảm nhiệm</strong>
              {taskAssignees.length ? <ul>{taskAssignees.map((person) => {
                const profile = people.find((candidate) => candidate.id === person.user_id);
                return <li key={person.user_id}>{profile?.display_name || profile?.username || "Tài khoản không còn hoạt động"}
                  <small> · Giao/nhận: {dateLabel(person.received_at)}</small></li>;
              })}</ul> : <p>Chưa có người nhận</p>}
              {owner ? <details className="priced__assignment">
                <summary>Giao việc cho nhân sự</summary>
                <small>Giao trực tiếp; thời gian giao được ghi là thời gian nhận.</small>
                {people.filter((person) => person.id !== userId || taskAssignees.some((assigned) => assigned.user_id === userId)).map((person) =>
                  <label className="priced__claim" key={person.id}><input type="checkbox"
                    checked={taskAssignees.some((assigned) => assigned.user_id === person.id)}
                    disabled={busy || row.status !== "open"}
                    onChange={(event) => void run(() => setPricedAssignee(row.id, person.id, event.target.checked))} />
                    {person.display_name || person.username || "Nhân sự"}</label>)}
                {taskAssignees.filter((assigned) => !people.some((person) => person.id === assigned.user_id)).map((assigned) =>
                  <label className="priced__claim" key={assigned.user_id}><input type="checkbox" checked
                    disabled={busy || row.status !== "open"}
                    onChange={() => void run(() => setPricedAssignee(row.id, assigned.user_id, false))} /> Tài khoản không còn hoạt động</label>)}
                {row.status !== "open" && <small>Mở lại task đã duyệt trước khi thay đổi người đảm nhiệm; task đã thanh toán không thể mở lại.</small>}
              </details> : <label className="priced__claim"><input type="checkbox" checked={claimed}
                disabled={busy || row.status !== "open"} onChange={(event) => void run(() => setPricedClaim(row.id, event.target.checked))} /> Nhận task</label>}
            </div>
            <div><strong>Kết quả mong muốn</strong><p>{row.expected_result || "Chưa có"}</p>
              <strong>Sửa lần cuối</strong><p>{row.last_revision || "Chưa có"}</p></div>
            <div><strong>Thời gian</strong><p>Tạo: {dateLabel(row.task_created_at)}<br />
              Duyệt: {dateLabel(row.approved_at)}<br />Thanh toán: {dateLabel(row.paid_at)}
              {taskMonth && <><br />Tháng báo cáo: {taskMonth.report_month.slice(0, 7)}
                {taskMonth.carried_from_month && <> · Chuyển từ {taskMonth.carried_from_month.slice(0, 7)}</>}</>}</p>
              {row.figma_url && <a href={row.figma_url} target="_blank" rel="noopener noreferrer">Mở sơ đồ Figma ↗</a>}</div>
            <div className="priced__images">
              {(["description", "result"] as const).map((field) => {
                const path = field === "description" ? row.description_image : row.result_image;
                const label = field === "description" ? "ảnh mô tả" : "ảnh kết quả";
                return <div className="priced__image" key={field}>
                  <span className="priced__image-title">{field === "description" ? "Ảnh mô tả" : "Ảnh kết quả"}</span>
                  {path && urls[path]
                    ? <button type="button" className="priced__thumb" aria-label={`Phóng to ${label} của ${row.title}`}
                      onClick={() => setViewer({ url: urls[path], title: `${field === "description" ? "Ảnh mô tả" : "Ảnh kết quả"} · ${row.title}` })}>
                      <Image src={urls[path]} width={200} height={125} alt={label} unoptimized />
                      <span className="priced__thumb-zoom">⤢ Phóng to</span></button>
                    : <div className="priced__thumb priced__thumb--empty">Chưa có ảnh</div>}
                  <label className="button priced__upload">
                    {path ? "Thay" : "Tải lên"} {label}
                    <input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy || editing !== null}
                      aria-label={`${path ? "Thay" : "Tải lên"} ${label} cho ${row.title}`}
                      onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = "";
                        uploadForTask(row, file, field);
                      }} />
                  </label>
                </div>;
              })}
              <small>PNG, JPEG hoặc WebP · tối đa 5 MB</small>
            </div>
          </div>
          {owner && <div className="priced__actions">
            <button type="button" className="button" disabled={busy || editing !== null}
              onClick={() => { setUnlockedPaidPrice(null); setDraft(makeDraft(row)); setEditing(row.id); }}>Sửa</button>
            {row.status === "paid" && <button type="button" className="button" disabled={busy || editing !== null}
              onClick={async () => {
                if (!await confirmAction({
                  title: "Mở sửa giá?", confirmLabel: "Mở sửa giá", subject: `${pricedTaskCode(row.id)} · ${row.title}`,
                  message: "Task đã thanh toán. Ngày thanh toán được giữ nguyên và mọi thay đổi sẽ được ghi lại.",
                })) return;
                setUnlockedPaidPrice(row.id); setDraft(makeDraft(row)); setEditing(row.id);
              }}>Mở sửa giá</button>}
            {row.status === "open" && <button type="button" className="button button--primary" disabled={busy}
              onClick={() => void approve(row)}>Duyệt hoàn thành</button>}
            {row.status === "approved" && <button type="button" className="button button--primary" disabled={busy || row.price_amount === null}
              onClick={async () => {
                const amount = row.price_amount;
                if (amount !== null && await confirmAction({
                  title: "Xác nhận đã thanh toán?", confirmLabel: "Đã thanh toán", subject: `${pricedTaskCode(row.id)} · ${row.title}`,
                  message: `Số tiền thanh toán: ${money(amount)}. Đây là tổng tiền của task.`,
                })) {
                  void run(() => payPricedTask(row.id, amount, row.updated_at));
                }
              }}>Xác nhận đã thanh toán</button>}
            {row.status === "approved" && <button type="button" className="button" disabled={busy}
              onClick={async () => {
                if (await confirmAction({
                  title: "Mở lại task?", confirmLabel: "Mở lại", subject: `${pricedTaskCode(row.id)} · ${row.title}`,
                  message: "Task sẽ quay về trạng thái đang treo.",
                })) void run(() => setPricedStatus(row.id, "open"));
              }}>Mở lại</button>}
          </div>}
          {owner && (() => {
            const transferred = !!row.monthly_task_id && !row.source_key && !row.created_monthly_by_claim;
            return transferred && <div className="priced__actions">
              <button type="button" className="button" disabled={busy || row.status !== "open"}
                title={row.status !== "open" ? "Chỉ hủy được khi task đang treo" : undefined}
                onClick={async () => {
                  if (await confirmAction({
                    title: "Hủy định giá?", confirmLabel: "Hủy định giá", cancelLabel: "Giữ nguyên", tone: "danger",
                    subject: `${pricedTaskCode(row.id)} · ${row.title}`,
                    message: "Task sẽ chỉ còn là công việc tháng và biến mất khỏi Nhiệm vụ định giá.",
                  })) void run(() => setMonthlyPriced(row.monthly_task_id as number, false));
                }}>Hủy định giá</button>
              {row.status !== "open" && <small>Task đã duyệt hoặc thanh toán không thể hủy định giá.</small>}
            </div>;
          })()}
          {owner && history.filter((entry) => entry.priced_task_id === row.id).map((entry) => {
            const source = entry.source_snapshot;
            const value = (key: string) => typeof source[key] === "string" && source[key] ? source[key] : "Không có";
            return <details className="priced__history" key={entry.id}>
              <summary>Lịch sử gộp công việc #{entry.source_monthly_task_id} · {dateLabel(entry.merged_at)}</summary>
              <p>Nội dung: {value("title")}<br />Nhóm: {value("group_name")}<br />
                Tháng báo cáo: {value("report_month")}<br />Ngày làm: {value("work_date")}<br />
                Trạng thái: {value("status")}<br />Ưu tiên: {value("priority")}<br />Ghi chú: {value("note")}<br />
                Người phụ trách: {entry.assignee_snapshot.map((person) => {
                  const profile = people.find((candidate) => candidate.id === person.user_id);
                  return profile?.display_name || profile?.username || "Tài khoản không còn hoạt động";
                }).join(", ") || "Không có"}</p>
            </details>;
          })}
          </div>}
          {editing === row.id && editor}
        </article>;
      })}
    </div>
    {matchedRows.length > 0 && <nav className="priced__pagination" aria-label="Phân trang nhiệm vụ">
      <span>{pageNumber * pageSize + 1}–{pageNumber * pageSize + visibleRows.length} / {matchedRows.length} task</span>
      <label>Hiển thị <select value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
        {[10, 20, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}</select> / trang</label>
      <button type="button" className="button" disabled={pageNumber === 0} onClick={() => goToPage(0)} aria-label="Trang đầu">«</button>
      <button type="button" className="button" disabled={pageNumber === 0} onClick={() => goToPage(pageNumber - 1)}>‹ Trước</button>
      <strong>Trang {pageNumber + 1}/{pageCount}</strong>
      <button type="button" className="button" disabled={pageNumber >= pageCount - 1} onClick={() => goToPage(pageNumber + 1)}>Sau ›</button>
      <button type="button" className="button" disabled={pageNumber >= pageCount - 1} onClick={() => goToPage(pageCount - 1)} aria-label="Trang cuối">»</button>
    </nav>}
  </section>;
}
