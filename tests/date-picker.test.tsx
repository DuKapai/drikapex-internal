import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import DatePicker from "../components/date-picker";

describe("month picker clearing", () => {
  it("allows an optional month filter to be cleared without changing required month pickers", () => {
    const optional = renderToStaticMarkup(<DatePicker kind="month" label="Lọc tháng" value="2026-12" clearable />);
    const required = renderToStaticMarkup(<DatePicker kind="month" label="Tháng báo cáo" value="2026-12" />);
    expect(optional).toContain("Xóa tháng");
    expect(required).not.toContain("Xóa tháng");
  });
});
