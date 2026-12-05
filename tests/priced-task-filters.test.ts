import { describe, expect, it } from "vitest";
import { emptyPricedFilters, isPricedTaskOnPage, matchesPricedTaskFilters, matchesPricedTaskMonth, pricedTaskTotals, similarPricedTasks } from "../lib/priced-task-filters";
import type { PricedAssignee, PricedTask } from "../supabase/priced-tasks-api";
import type { TaskPerson } from "../supabase/monthly-tasks-api";

const task: PricedTask = {
  id: 1, monthly_task_id: null, created_monthly_by_claim: false, source_key: "figma-01", title: "Thiết kế bản đồ",
  task_type: "design", price_min: 0, price_max: null, description_image: null,
  final_amount: null, price_amount: 0, figma_url: null,
  expected_result: "Hoàn thành giao diện", result_image: null, last_revision: null,
  status: "open", task_created_at: null, approved_at: null, paid_at: null, updated_at: "",
};
const people: TaskPerson[] = [{ id: "alice", display_name: "Trường", username: "truong0003" }];
const assigned: PricedAssignee[] = [{ task_id: 1, user_id: "alice", received_at: null }];
const match = (filters: Partial<typeof emptyPricedFilters>, row = task, members = assigned) =>
  matchesPricedTaskFilters(row, members, people, "alice", { ...emptyPricedFilters, ...filters });

describe("priced task filters", () => {
  it("searches without Vietnamese accents across task text and assignees in any order", () => {
    expect(match({ search: "TRUONG ban do" })).toBe(true);
    expect(match({ search: "giao dien" })).toBe(true);
    expect(match({ search: "truong khongco" })).toBe(false);
  });

  it("combines status, type, assignee and pricing filters", () => {
    expect(match({ status: "open", type: "design", assignee: "mine", price: "priced" })).toBe(true);
    expect(match({ status: "paid", type: "design" })).toBe(false);
    expect(match({ assignee: "unassigned" })).toBe(false);
    expect(match({ assignee: "unassigned", type: "unknown", price: "unpriced" },
      { ...task, task_type: null, price_amount: null }, [])).toBe(true);
    expect(match({ assignee: "other" })).toBe(false);
  });

  it("keeps Figma tasks in their source page and shows any linked task on the monthly page", () => {
    const linkedFigma = { ...task, monthly_task_id: 5 };
    expect(isPricedTaskOnPage(linkedFigma, "figma")).toBe(true);
    expect(isPricedTaskOnPage(linkedFigma, "monthly")).toBe(true);
    const monthly = { ...task, source_key: null, monthly_task_id: 5 };
    expect(isPricedTaskOnPage(monthly, "figma")).toBe(false);
    expect(isPricedTaskOnPage(monthly, "monthly")).toBe(true);
    const direct = { ...task, source_key: null };
    expect(isPricedTaskOnPage(direct, "figma")).toBe(true);
    expect(isPricedTaskOnPage(direct, "monthly")).toBe(false);
    expect(isPricedTaskOnPage({ ...direct, monthly_task_id: 5, created_monthly_by_claim: true }, "figma")).toBe(true);
  });

  it("suggests similar tasks without conflating them or considering itself", () => {
    const similar = { ...task, id: 2, title: "Thiet ke ban do server" };
    expect(similarPricedTasks("thiết kế bản đồ", [task, similar], 1).map((row) => row.id)).toEqual([2]);
    expect(similarPricedTasks("thiết", [task, similar], null)).toEqual([]);
  });

  it("sums the single price by status and counts unknown historical amounts", () => {
    const result = pricedTaskTotals([
      { ...task, price_amount: 100 },
      { ...task, id: 2, price_amount: null, price_min: 100, price_max: 200 },
      { ...task, id: 3, status: "approved", price_amount: 120 },
      { ...task, id: 4, status: "paid", price_amount: null },
    ]);
    expect(result).toEqual({ open: 100, approved: 120, paid: 0, unpriced: 1, approvedUnknown: 0, paidUnknown: 1 });
    expect(pricedTaskTotals([{ ...task, price_amount: Number.MAX_SAFE_INTEGER }, { ...task, price_amount: 1 }])).toBeNull();
  });

  it("uses the current report month, not the original work date, after rollover", () => {
    const month = { priced_task_id: 1, report_month: "2026-02-01", work_date: "2026-01-19", carried_from_month: "2026-01-01", in_progress: true };
    expect(matchesPricedTaskMonth(month, "2026-02", "")).toBe(true);
    expect(matchesPricedTaskMonth(month, "2026-01", "")).toBe(false);
    expect(matchesPricedTaskMonth(month, "2026-02", "2026-01-19")).toBe(true);
    expect(matchesPricedTaskMonth(month, "2026-02", "2026-02-19")).toBe(false);
    expect(matchesPricedTaskMonth(undefined, "2026-02", "")).toBe(false);
  });
});
