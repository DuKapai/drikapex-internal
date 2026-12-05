import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/supabase/client", () => ({
  getSupabaseClient: () => ({ from: mocks.from }),
}));
vi.mock("@/supabase/errors", () => ({
  getSafeErrorMessage: () => "Không thể tải công việc.",
}));

import { loadMonthlyTasks } from "../supabase/monthly-tasks-api";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("monthly task loading", () => {
  it("keeps existing tasks available and reports when rollover is not installed", async () => {
    const task = {
      id: 8, report_month: "2026-11-01", title: "Existing work",
      group_name: "CÔNG VIỆC CHUNG", priority: null, assignee_id: "employee-1",
      source_assignee: null, status: "Đang thực hiện", work_date: null,
      note: null, source_key: null,
    };
    const taskQuery = { select: vi.fn(), eq: vi.fn(), order: vi.fn(), range: vi.fn() };
    taskQuery.select.mockReturnValue(taskQuery);
    taskQuery.eq.mockReturnValue(taskQuery);
    taskQuery.order.mockReturnValue(taskQuery);
    taskQuery.range
      .mockResolvedValueOnce({ data: null, error: { code: "42703", message: "column carried_from_month does not exist" } })
      .mockResolvedValueOnce({ data: [task], error: null });
    const assignmentQuery = { select: vi.fn(), in: vi.fn() };
    assignmentQuery.select.mockReturnValue(assignmentQuery);
    assignmentQuery.in.mockResolvedValue({ data: [], error: null });
    mocks.from.mockImplementation((table: string) => table === "monthly_tasks" ? taskQuery : assignmentQuery);

    await expect(loadMonthlyTasks("2026-11")).resolves.toEqual({
      rows: [{ ...task, carried_from_month: null, assignee_ids: ["employee-1"] }],
      teamAssignmentsAvailable: true,
      rolloverAvailable: false,
    });
  });

  it("keeps legacy tasks visible when the team-assignment table is not installed", async () => {
    const task = {
      id: 8,
      report_month: "2026-11-01",
      carried_from_month: "2026-10-01",
      title: "Existing work",
      group_name: "CÔNG VIỆC CHUNG",
      priority: null,
      assignee_id: "employee-1",
      source_assignee: null,
      status: "Đang thực hiện",
      work_date: null,
      note: null,
      source_key: null,
    };
    const taskQuery = { select: vi.fn(), eq: vi.fn(), order: vi.fn(), range: vi.fn() };
    taskQuery.select.mockReturnValue(taskQuery);
    taskQuery.eq.mockReturnValue(taskQuery);
    taskQuery.order.mockReturnValue(taskQuery);
    taskQuery.range.mockResolvedValue({ data: [task], error: null });

    const assignmentQuery = { select: vi.fn(), in: vi.fn(), limit: vi.fn() };
    assignmentQuery.select.mockReturnValue(assignmentQuery);
    assignmentQuery.in.mockResolvedValue({ data: null, error: { code: "PGRST205" } });

    mocks.from.mockImplementation((table: string) =>
      table === "monthly_tasks" ? taskQuery : assignmentQuery,
    );

    await expect(loadMonthlyTasks("2026-11")).resolves.toEqual({
      rows: [{ ...task, assignee_ids: ["employee-1"] }],
      teamAssignmentsAvailable: false,
      rolloverAvailable: true,
    });
    expect(taskQuery.order).toHaveBeenNthCalledWith(1, "carried_from_month", {
      ascending: true, nullsFirst: false,
    });
  });
});
