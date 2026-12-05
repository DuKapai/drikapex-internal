import { getSupabaseClient } from "@/supabase/client";
import { getSafeErrorMessage } from "@/supabase/errors";

export type PricedTaskStatus = "open" | "approved" | "paid";
export type PricedTaskType = "technology" | "design" | null;
export type PricedTask = {
  id: number;
  monthly_task_id: number | null;
  created_monthly_by_claim: boolean;
  transferred_at?: string | null;
  source_key: string | null;
  title: string;
  task_type: PricedTaskType;
  price_min: number | null;
  price_max: number | null;
  final_amount: number | null;
  price_amount: number | null;
  figma_url: string | null;
  description_image: string | null;
  expected_result: string | null;
  result_image: string | null;
  last_revision: string | null;
  status: PricedTaskStatus;
  task_created_at: string | null;
  approved_at: string | null;
  paid_at: string | null;
  updated_at: string;
};
export type PricedAssignee = { task_id: number; user_id: string; received_at: string | null };
export type PricedTaskMonth = { priced_task_id: number; report_month: string; work_date: string | null; carried_from_month: string | null; in_progress: boolean };
export type PricedMergeHistory = {
  id: number; priced_task_id: number; source_monthly_task_id: number;
  target_monthly_task_id: number; merged_at: string;
  source_snapshot: Record<string, unknown>; assignee_snapshot: { user_id: string; assigned_at: string | null }[];
};
export type PricedTaskInput = Pick<PricedTask, "title" | "task_type" | "price_amount" |
  "description_image" | "expected_result" | "result_image" | "last_revision" | "figma_url">;

function failure(error: unknown): Error {
  if (typeof error === "object" && error !== null && "code" in error &&
    (error.code === "42P01" || error.code === "42703" || error.code === "PGRST205" || error.code === "PGRST202" || error.code === "PGRST204")) {
    return new Error("Chức năng định giá chưa được cài đặt đầy đủ trên Supabase. Liên hệ quản trị viên.");
  }
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") {
    const messages: Record<string, string> = {
      "This report month is locked": "Tháng công việc đã khóa; không thể thay đổi người nhận hoặc liên kết.",
      "Approved or paid tasks cannot be claimed": "Task đã duyệt hoặc thanh toán, không thể thay đổi người nhận.",
      "Only the owner can assign priced tasks": "Chỉ Người sáng lập có thể giao task cho nhân sự.",
      "Assignee must have an active profile": "Nhân sự phải có tài khoản đang hoạt động.",
      "Invalid assignee": "Thông tin nhân sự không hợp lệ.",
      "Approve the task before payment": "Hãy duyệt task trước khi xác nhận thanh toán.",
      "Paid tasks cannot be reopened": "Task đã thanh toán không thể mở lại tự động; cần kiểm tra đối soát.",
      "Task is already linked to monthly work": "Task đã liên kết với một công việc tháng.",
      "Only a task automatically created by claiming can be merged": "Chỉ có thể gộp công việc tháng được tự động tạo khi nhận task.",
      "Monthly task already has a priced record with details; review it before linking": "Công việc tháng đã có bảng giá chứa dữ liệu; cần kiểm tra trước khi gộp.",
      "Approved or paid task assignments cannot be changed": "Không thể thay đổi người phụ trách của task đã duyệt hoặc thanh toán. Owner cần mở lại task trước.",
      "Approved or paid tasks cannot be disabled": "Không thể bỏ task trả phí đã duyệt hoặc thanh toán. Owner cần mở lại task trước.",
      "Task changed; refresh before saving": "Task đã được người khác cập nhật. Hủy sửa và tải lại trước khi lưu.",
      "Task image changed; refresh before saving": "Ảnh đã được người khác cập nhật. Hãy thử tải ảnh lên lại.",
      "Uploaded image not found": "Không tìm thấy ảnh vừa tải lên. Hãy thử lại.",
      "Invalid task details": "Thông tin task hoặc mức giá không hợp lệ.",
      "Confirm a final amount before approval": "Hãy xác nhận giá cuối cùng trước khi duyệt.",
      "Confirm a final amount before payment": "Hãy xác nhận giá cuối cùng trước khi thanh toán.",
      "Confirm payment against the current task version": "Cần xác nhận thanh toán với dữ liệu task mới nhất.",
      "Reopen the task before changing its estimated price": "Mở lại task trước khi thay đổi giá dự kiến.",
      "Unlock paid task price before changing it": "Hãy mở sửa giá trước khi thay đổi task đã thanh toán.",
      "Paid task price cannot be empty": "Giá của task đã thanh toán không được để trống.",
      "Approved task price cannot be empty": "Giá của task đã duyệt không được để trống.",
      "Set the task price before approval": "Hãy nhập giá trước khi duyệt task.",
      "Set the task price before payment": "Hãy nhập giá trước khi xác nhận thanh toán.",
      "Invalid Figma URL": "Liên kết phải là địa chỉ https://www.figma.com/ hoặc https://figma.com/.",
      "Only a task transferred from monthly work can be cancelled there": "Task này không được chuyển từ Công việc tháng nên không thể hủy định giá tại đây.",
    };
    if (messages[error.message]) return new Error(messages[error.message]);
  }
  return new Error(getSafeErrorMessage(error));
}

export async function loadPricedTasks(): Promise<{ rows: PricedTask[]; assignees: PricedAssignee[] }> {
  const client = getSupabaseClient();
  const rows: PricedTask[] = [];
  const assignees: PricedAssignee[] = [];
  const size = 1000;
  for (let offset = 0; ; offset += size) {
    const { data, error } = await client.from("priced_tasks")
      .select("id,monthly_task_id      ,created_monthly_by_claim,transferred_at,source_key,title,task_type,price_min,price_max,final_amount,price_amount,figma_url,description_image,expected_result,result_image,last_revision,status,task_created_at,approved_at,paid_at,updated_at")
      .eq("active", true).order("id").range(offset, offset + size - 1);
    if (error) throw failure(error);
          const visible = data.filter((row) => row.monthly_task_id === null || row.transferred_at);
          rows.push(...visible);
          if (visible.length) {
      for (let participantOffset = 0; ; participantOffset += size) {
        const { data: participants, error: participantError } = await client.from("priced_task_assignees")
                .select("task_id,user_id,received_at").in("task_id", visible.map((row) => row.id))
          .order("task_id").order("user_id").range(participantOffset, participantOffset + size - 1);
        if (participantError) throw failure(participantError);
        assignees.push(...participants);
        if (participants.length < size) break;
      }
    }
    if (data.length < size) return { rows, assignees };
  }
}

export async function loadPricedTaskMonths(): Promise<PricedTaskMonth[]> {
  const rows: PricedTaskMonth[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await getSupabaseClient().rpc("list_priced_task_months")
      .order("priced_task_id").range(offset, offset + 999);
    if (error) throw failure(error);
    if (!Array.isArray(data) || !data.every((item: unknown) =>
      typeof item === "object" && item !== null &&
      "priced_task_id" in item && typeof item.priced_task_id === "number" &&
      "report_month" in item && typeof item.report_month === "string" &&
      "work_date" in item && (typeof item.work_date === "string" || item.work_date === null) &&
      "carried_from_month" in item && (typeof item.carried_from_month === "string" || item.carried_from_month === null) &&
      "in_progress" in item && typeof item.in_progress === "boolean")) {
      throw new Error("Dữ liệu tháng công việc không hợp lệ.");
    }
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

export async function loadPricedMergeHistory(): Promise<PricedMergeHistory[]> {
  const rows: PricedMergeHistory[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await getSupabaseClient().from("priced_task_merge_history")
      .select("id,priced_task_id,source_monthly_task_id,target_monthly_task_id,merged_at,source_snapshot,assignee_snapshot")
      .order("id", { ascending: false }).range(offset, offset + 999);
    if (error) throw failure(error);
    for (const row of data) {
      if (typeof row.source_snapshot !== "object" || row.source_snapshot === null || Array.isArray(row.source_snapshot) ||
        !Array.isArray(row.assignee_snapshot) || !row.assignee_snapshot.every((person: unknown) =>
          typeof person === "object" && person !== null && "user_id" in person && typeof person.user_id === "string" &&
          "assigned_at" in person && (person.assigned_at === null || typeof person.assigned_at === "string"))) {
        throw new Error("Lịch sử gộp task không hợp lệ.");
      }
      rows.push(row);
    }
    if (data.length < 1000) return rows;
  }
}

export async function loadMonthlyPricedLinks(ids: number[]): Promise<{ monthlyId: number; pricedId: number }[]> {
  const result: { monthlyId: number; pricedId: number }[] = [];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const { data, error } = await getSupabaseClient().from("priced_tasks")
      .select("id,monthly_task_id").eq("active", true).not("transferred_at", "is", null).in("monthly_task_id", ids.slice(offset, offset + 100));
    if (error) throw failure(error);
    result.push(...data.flatMap((row) => typeof row.monthly_task_id === "number" ? [{ monthlyId: row.monthly_task_id, pricedId: row.id }] : []));
  }
  return result;
}

export async function setMonthlyPriced(id: number, enabled: boolean): Promise<void> {
  const { error } = await getSupabaseClient().rpc("set_monthly_task_priced", { p_task_id: id, p_enabled: enabled });
  if (error) throw failure(error);
}

export async function setPricedClaim(id: number, claim: boolean): Promise<void> {
  const { error } = await getSupabaseClient().rpc("set_priced_task_claim", { p_id: id, p_claim: claim });
  if (error) throw failure(error);
}

export async function setPricedAssignee(id: number, userId: string, assigned: boolean): Promise<void> {
  const { error } = await getSupabaseClient().rpc("set_priced_task_assignee", {
    p_id: id, p_user_id: userId, p_assigned: assigned,
  });
  if (error) throw failure(error);
}

export async function savePricedTask(id: number | null, input: PricedTaskInput, expectedUpdatedAt: string | null, confirmPaidChange = false): Promise<void> {
  const { error } = await getSupabaseClient().rpc("save_priced_task_single_price", {
    p_id: id, p_title: input.title, p_type: input.task_type,
    p_price_amount: input.price_amount,
    p_expected_result: input.expected_result, p_last_revision: input.last_revision,
    p_description_image: input.description_image, p_result_image: input.result_image,
    p_expected_updated_at: expectedUpdatedAt,
    p_figma_url: input.figma_url,
    p_confirm_paid_change: confirmPaidChange,
  });
  if (error) throw failure(error);
}

export async function approvePricedTask(id: number, expectedUpdatedAt: string): Promise<void> {
  const { error } = await getSupabaseClient().rpc("approve_priced_task_single_price", {
    p_id: id, p_expected_updated_at: expectedUpdatedAt,
  });
  if (error) throw failure(error);
}

export async function payPricedTask(id: number, amount: number, expectedUpdatedAt: string): Promise<void> {
  const { error } = await getSupabaseClient().rpc("pay_priced_task_single_price", {
    p_id: id, p_expected_amount: amount, p_expected_updated_at: expectedUpdatedAt,
  });
  if (error) throw failure(error);
}

export async function setPricedStatus(id: number, status: PricedTaskStatus): Promise<void> {
  const { error } = await getSupabaseClient().rpc("set_priced_task_status", { p_id: id, p_status: status });
  if (error) throw failure(error);
}

export async function linkPricedTask(id: number, monthlyId: number): Promise<void> {
  const { error } = await getSupabaseClient().rpc("link_priced_task", { p_id: id, p_monthly_id: monthlyId });
  if (error) throw failure(error);
}

export async function uploadPricedImage(file: File, userId: string): Promise<string> {
  const extensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
  const extension = extensions[file.type];
  if (!extension || file.size > 5 * 1024 * 1024 || file.size === 0) {
    throw new Error("Chọn ảnh PNG, JPEG hoặc WebP không quá 5 MB.");
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const path = `${userId}/${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}.${extension}`;
  const { error } = await getSupabaseClient().storage.from("priced-task-images")
    .upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw failure(error);
  return path;
}

export async function setPricedImage(
  id: number, field: "description" | "result", path: string, previousPath: string | null,
): Promise<void> {
  const { error } = await getSupabaseClient().rpc("set_priced_task_image", {
    p_id: id, p_field: field, p_image_path: path, p_expected_image: previousPath,
  });
  if (error) throw failure(error);
}

export async function getPricedImageUrls(paths: string[]): Promise<Record<string, string>> {
  const urls: Record<string, string> = {};
  for (let offset = 0; offset < paths.length; offset += 100) {
    const batch = paths.slice(offset, offset + 100);
    const { data, error } = await getSupabaseClient().storage.from("priced-task-images").createSignedUrls(batch, 3600);
    if (error) throw failure(error);
    for (let i = 0; i < batch.length; i++) {
      const result = data[i];
      if (!result?.signedUrl || result.error) throw new Error("Không thể tải ảnh task.");
      urls[batch[i]] = result.signedUrl;
    }
  }
  return urls;
}
