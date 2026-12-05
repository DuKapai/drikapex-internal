import { getSupabaseClient } from "@/supabase/client";
import { getSafeErrorMessage } from "@/supabase/errors";

export type UserNotificationKind = "task_assigned" | "task_deadline";

export type UserNotification = {
  id: number;
  kind: UserNotificationKind;
  title: string;
  body: string;
  task_id: number | null;
  task_title: string | null;
  report_month: string | null;
  read_at: string | null;
  created_at: string;
};

export type NotificationLoad = { items: UserNotification[]; available: boolean };

const columns = "id,kind,title,body:content,task_id,task_title,report_month,read_at,created_at";

function isMissingSchema(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === "42P01" || error.code === "42703" || error.code === "PGRST205" || error.code === "PGRST202" || error.code === "42883";
}

function isKind(value: unknown): value is UserNotificationKind {
  return value === "task_assigned" || value === "task_deadline";
}

export async function syncNotifications(): Promise<void> {
  const { error } = await getSupabaseClient().rpc("sync_my_notifications");
  if (error && !isMissingSchema(error)) throw new Error(getSafeErrorMessage(error));
}

export async function loadNotifications(limit = 100): Promise<NotificationLoad> {
  const { data, error } = await getSupabaseClient().from("notifications")
    .select(columns).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(limit);
  if (error) {
    if (isMissingSchema(error)) return { items: [], available: false };
    throw new Error(getSafeErrorMessage(error));
  }
  return { items: (data ?? []).filter((row) => isKind(row.kind)) as UserNotification[], available: true };
}

export async function markNotificationsRead(ids: number[]): Promise<void> {
  if (!ids.length) return;
  const { error } = await getSupabaseClient().from("notifications")
    .update({ read_at: new Date().toISOString() }).in("id", ids).is("read_at", null);
  if (error) throw new Error(getSafeErrorMessage(error));
}

export async function deleteNotification(id: number): Promise<void> {
  const { error } = await getSupabaseClient().from("notifications").delete().eq("id", id);
  if (error) throw new Error(getSafeErrorMessage(error));
}

// A task keeps its id when it rolls into the next month, so look up its current month.
export async function findTaskMonth(taskId: number): Promise<string | null> {
  const { data, error } = await getSupabaseClient().from("monthly_tasks")
    .select("report_month").eq("id", taskId).maybeSingle();
  if (error) throw new Error(getSafeErrorMessage(error));
  return typeof data?.report_month === "string" ? data.report_month.slice(0, 7) : null;
}
