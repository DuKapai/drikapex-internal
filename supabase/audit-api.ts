import { getSupabaseClient } from "@/supabase/client";
import { getSafeErrorMessage } from "@/supabase/errors";

export type AuditGroup = "all" | "presence" | "auth" | "create" | "update" | "delete" | "other";

export type AuditEntry = {
  id: number;
  user_id: string | null;
  action: string;
  module: string | null;
  target_type: string | null;
  target_id: string | null;
  description: string | null;
  device: string | null;
  ip_address: string | null;
  metadata: { changes?: Record<string, { old?: string | null; new?: string | null; changed?: boolean }> } | null;
  created_at: string;
  actor_name: string;
};

export type AuditQuery = { page: number; pageSize: number; group: AuditGroup; userId: string; search: string; from: string; to: string };
export type AuditPage = { entries: AuditEntry[]; total: number; enhanced: boolean };

export const auditGroupActions: Record<Exclude<AuditGroup, "all" | "other">, string[]> = {
  presence: ["ONLINE", "OFFLINE"],
  auth: ["LOGIN", "LOGOUT"],
  create: ["INSERT"],
  update: ["UPDATE"],
  delete: ["DELETE"],
};

export function auditGroupOf(action: string): Exclude<AuditGroup, "all"> {
  for (const [group, actions] of Object.entries(auditGroupActions)) if (actions.includes(action)) return group as Exclude<AuditGroup, "all">;
  return "other";
}

const baseColumns = "id,user_id,action,module,target_type,target_id,description,created_at";
const fullColumns = `${baseColumns},device,ip_address,metadata`;

function dayStart(value: string) {
  return new Date(`${value}T00:00:00`).toISOString();
}

function dayEnd(value: string) {
  const date = new Date(`${value}T00:00:00`);
  date.setDate(date.getDate() + 1);
  return date.toISOString();
}

export async function loadAuditPage(query: AuditQuery): Promise<AuditPage> {
  const client = getSupabaseClient();
  const run = async (columns: string) => {
    let request = client.from("audit_logs").select(columns, { count: "exact" });
    if (query.group === "other") {
      const known = Object.values(auditGroupActions).flat();
      request = request.not("action", "in", `(${known.join(",")})`);
    } else if (query.group !== "all") request = request.in("action", auditGroupActions[query.group]);
    if (query.userId) request = request.eq("user_id", query.userId);
    if (query.from) request = request.gte("created_at", dayStart(query.from));
    if (query.to) request = request.lt("created_at", dayEnd(query.to));
    const term = query.search.trim().replace(/[%,()*]/g, " ");
    if (term) request = request.or(`description.ilike.%${term}%,module.ilike.%${term}%,target_type.ilike.%${term}%`);
    const start = query.page * query.pageSize;
    return request.order("created_at", { ascending: false }).order("id", { ascending: false }).range(start, start + query.pageSize - 1);
  };

  let enhanced = true;
  let result = await run(fullColumns);
  if (result.error && (result.error.code === "42703" || result.error.code === "PGRST204")) {
    enhanced = false;
    result = await run(baseColumns);
  }
  if (result.error) throw new Error(getSafeErrorMessage(result.error));

  const rows = (result.data ?? []) as unknown as Omit<AuditEntry, "actor_name">[];
  const ids = [...new Set(rows.map((row) => row.user_id).filter((id): id is string => !!id))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data } = await client.from("profiles").select("id,display_name,username").in("id", ids);
    for (const profile of data ?? []) names.set(profile.id, profile.display_name || profile.username || "Không tên");
  }
  return {
    enhanced,
    total: result.count ?? rows.length,
    entries: rows.map((row) => ({
      ...row,
      device: row.device ?? null,
      ip_address: row.ip_address ?? null,
      metadata: row.metadata ?? null,
      actor_name: row.user_id ? names.get(row.user_id) ?? "Tài khoản đã xóa" : "Hệ thống",
    })),
  };
}

export async function loadAuditPeople(): Promise<{ id: string; name: string }[]> {
  const { data, error } = await getSupabaseClient().from("profiles").select("id,display_name,username").order("display_name");
  if (error) throw new Error(getSafeErrorMessage(error));
  return (data ?? []).map((row) => ({ id: row.id, name: row.display_name || row.username || "Không tên" }));
}

export async function logAuthEvent(action: "LOGIN" | "LOGOUT", device: string): Promise<void> {
  try {
    await getSupabaseClient().rpc("log_auth_event", { p_action: action, p_device: device });
  } catch {
    // Audit logging must never block signing in or out.
  }
}
