import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/supabase/monthly-tasks-api", () => ({}));
vi.mock("@/supabase/priced-tasks-api", () => ({}));
vi.mock("@/lib/priced-task-filters", () => import("../lib/priced-task-filters"));
vi.mock("@/components/date-picker", () => import("../components/date-picker"));
vi.mock("@/components/confirm-dialog", () => import("../components/confirm-dialog"));

import PricedTasks from "../components/priced-tasks";

describe("priced task guidance", () => {
  it("explains the two views and distinguishes records from payments", () => {
    const markup = renderToStaticMarkup(<PricedTasks userId="user" owner onDirtyChange={() => {}} />);
    expect(markup).toContain("Hướng dẫn nhanh: hai cách xem, một nhiệm vụ");
    expect(markup).toContain("Theo Công việc tháng");
    expect(markup).toContain("Cùng mã NV là cùng một nhiệm vụ");
    expect(markup).toContain("Mã khác nhau có thể là bản ghi trùng");
    expect(markup).toContain("Figma và Excel bên ngoài không tự đồng bộ");
  });
});
