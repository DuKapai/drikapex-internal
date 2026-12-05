import { normalizeTaskSearch } from "./monthly-tasks";
import type { TaskPerson } from "../supabase/monthly-tasks-api";
import type { PricedAssignee, PricedTask, PricedTaskMonth } from "../supabase/priced-tasks-api";

export type PricedTaskFilters = {
  search: string;
  status: string;
  type: string;
  assignee: string;
  price: string;
};

export const emptyPricedFilters: PricedTaskFilters = {
  search: "", status: "", type: "", assignee: "", price: "",
};

export type PricedTaskPage = "figma" | "monthly";

export function matchesPricedTaskMonth(month: PricedTaskMonth | undefined, reportMonth: string, workDate: string): boolean {
  return (!reportMonth || month?.report_month.slice(0, 7) === reportMonth)
    && (!workDate || month?.work_date === workDate);
}

export function pricedTaskCode(id: number): string {
  return `NV-${id}`;
}

export function similarPricedTasks(title: string, rows: PricedTask[], excludeId: number | null): PricedTask[] {
  const words = (value: string) => new Set(normalizeTaskSearch(value).split(/[^a-z0-9]+/).filter((word) => word.length >= 3));
  const query = words(title);
  if (query.size < 2) return [];
  return rows.flatMap((row) => {
    if (row.id === excludeId) return [];
    const candidate = words(row.title);
    const common = [...query].filter((word) => candidate.has(word)).length;
    const score = common / Math.max(query.size, candidate.size);
    return common >= 2 && score >= 0.6 ? [{ row, score }] : [];
  }).sort((a, b) => b.score - a.score).slice(0, 5).map(({ row }) => row);
}

export function pricedTaskTotals(rows: PricedTask[]) {
  let open = 0, approved = 0, paid = 0;
  let unpriced = 0, approvedUnknown = 0, paidUnknown = 0;
  for (const row of rows) {
    if (row.status === "open") {
      if (row.price_amount === null) unpriced++;
      else open += row.price_amount;
    } else if (row.status === "approved") {
      if (row.price_amount === null) approvedUnknown++;
      else approved += row.price_amount;
    } else {
      if (row.price_amount === null) paidUnknown++;
      else paid += row.price_amount;
    }
  }
  if (![open, approved, paid].every(Number.isSafeInteger)) {
    return null;
  }
  return { open, approved, paid, unpriced, approvedUnknown, paidUnknown };
}

export function isPricedTaskOnPage(task: PricedTask, page: PricedTaskPage): boolean {
  if (page === "monthly") return task.monthly_task_id !== null;
  return task.source_key?.startsWith("figma-") === true
    || task.monthly_task_id === null || task.created_monthly_by_claim;
}

export function matchesPricedTaskFilters(
  task: PricedTask, assignees: PricedAssignee[], people: TaskPerson[], userId: string, filters: PricedTaskFilters,
): boolean {
  const taskAssignees = assignees.filter((person) => person.task_id === task.id);
  const names = people.filter((person) => taskAssignees.some((assignee) => assignee.user_id === person.id))
    .flatMap((person) => [person.display_name ?? "", person.username ?? ""]);
  const text = normalizeTaskSearch([task.title, task.expected_result ?? "", task.last_revision ?? "", ...names].join(" "));
  const words = normalizeTaskSearch(filters.search).split(/\s+/).filter(Boolean);
  return words.every((word) => text.includes(word))
    && (!filters.status || task.status === filters.status)
    && (!filters.type || (filters.type === "unknown" ? task.task_type === null : task.task_type === filters.type))
    && (!filters.assignee || (filters.assignee === "unassigned" ? taskAssignees.length === 0 :
      taskAssignees.some((person) => person.user_id === (filters.assignee === "mine" ? userId : filters.assignee))))
    && (!filters.price || (filters.price === "priced" ? task.price_amount !== null : task.price_amount === null));
}
