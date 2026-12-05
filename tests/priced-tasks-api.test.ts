import { beforeEach, describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({ rpc: vi.fn(), upload: vi.fn(), from: vi.fn() }));
vi.mock("@/supabase/client", () => ({
  getSupabaseClient: () => ({ rpc: client.rpc, storage: { from: client.from } }),
}));
vi.mock("@/supabase/errors", () => ({ getSafeErrorMessage: () => "Không thể hoàn tất yêu cầu." }));

import { approvePricedTask, payPricedTask, savePricedTask, setPricedAssignee, setPricedClaim, setPricedImage, setPricedStatus, uploadPricedImage } from "../supabase/priced-tasks-api";

const userId = "00000000-0000-0000-0000-000000000002";

beforeEach(() => {
  vi.clearAllMocks();
  client.rpc.mockResolvedValue({ error: null });
  client.from.mockReturnValue({ upload: client.upload });
  client.upload.mockResolvedValue({ error: null });
});

describe("priced tasks", () => {
  it("uses the last-seen version when saving to prevent overwrites", async () => {
    client.rpc.mockResolvedValueOnce({ error: { code: "40001", message: "Task changed; refresh before saving" } });
    await expect(savePricedTask(4, {
      title: "Test", task_type: null, price_amount: null,
      expected_result: null, last_revision: null, description_image: null, result_image: null, figma_url: null,
    }, "2026-01-01T00:00:00Z")).rejects.toThrow("đã được người khác cập nhật");
    expect(client.rpc).toHaveBeenCalledWith("save_priced_task_single_price", expect.objectContaining({
      p_id: 4, p_price_amount: null, p_confirm_paid_change: false, p_expected_updated_at: "2026-01-01T00:00:00Z",
    }));
  });

  it("approves the existing price against the displayed task version", async () => {
    await approvePricedTask(4, "2026-01-01T00:00:00Z");
    expect(client.rpc).toHaveBeenCalledWith("approve_priced_task_single_price", {
      p_id: 4, p_expected_updated_at: "2026-01-01T00:00:00Z",
    });
  });

  it("checks the displayed amount and version when confirming payment", async () => {
    client.rpc.mockResolvedValueOnce({ error: { message: "Task changed; refresh before saving" } });
    await expect(payPricedTask(4, 125000, "2026-01-01T00:00:00Z")).rejects.toThrow("đã được người khác cập nhật");
    expect(client.rpc).toHaveBeenCalledWith("pay_priced_task_single_price", {
      p_id: 4, p_expected_amount: 125000, p_expected_updated_at: "2026-01-01T00:00:00Z",
    });
  });

  it("explicitly confirms a paid-price edit", async () => {
    await savePricedTask(4, {
      title: "Test", task_type: null, price_amount: 125000,
      expected_result: null, last_revision: null, description_image: null, result_image: null, figma_url: null,
    }, "version", true);
    expect(client.rpc).toHaveBeenCalledWith("save_priced_task_single_price", expect.objectContaining({
      p_price_amount: 125000, p_confirm_paid_change: true, p_expected_updated_at: "version",
    }));
  });

  it("surfaces locked-month and approval errors", async () => {
    client.rpc.mockResolvedValueOnce({ error: { message: "This report month is locked" } });
    await expect(setPricedClaim(7, true)).rejects.toThrow("đã khóa");
    client.rpc.mockResolvedValueOnce({ error: { message: "Approve the task before payment" } });
    await expect(setPricedStatus(7, "paid")).rejects.toThrow("duyệt task");
  });

  it("assigns the selected person and surfaces authorization errors", async () => {
    await setPricedAssignee(7, userId, true);
    expect(client.rpc).toHaveBeenCalledWith("set_priced_task_assignee", {
      p_id: 7, p_user_id: userId, p_assigned: true,
    });
    client.rpc.mockResolvedValueOnce({ error: { message: "Only the owner can assign priced tasks" } });
    await expect(setPricedAssignee(7, userId, false)).rejects.toThrow("Chỉ Người sáng lập");
  });

  it("rejects unsupported and oversized images before upload", async () => {
    await expect(uploadPricedImage(new File(["x"], "file.svg", { type: "image/svg+xml" }), userId))
      .rejects.toThrow("PNG, JPEG hoặc WebP");
    await expect(uploadPricedImage(new File([new Uint8Array(5 * 1024 * 1024 + 1)], "file.png", { type: "image/png" }), userId))
      .rejects.toThrow("không quá 5 MB");
    expect(client.upload).not.toHaveBeenCalled();
  });

  it("uploads a valid image with a generated name and no overwrite", async () => {
    const path = await uploadPricedImage(new File(["image"], "original.png", { type: "image/png" }), userId);
    expect(path).toMatch(new RegExp(`^${userId}/[a-f0-9]{32}\\.png$`));
    expect(client.from).toHaveBeenCalledWith("priced-task-images");
    expect(client.upload).toHaveBeenCalledWith(path, expect.any(File), { contentType: "image/png", upsert: false });
  });

  it("saves only the selected image and reports concurrent replacements", async () => {
    client.rpc.mockResolvedValueOnce({ error: { message: "Task image changed; refresh before saving" } });
    await expect(setPricedImage(4, "result", `${userId}/new.png`, "old.png"))
      .rejects.toThrow("Ảnh đã được người khác cập nhật");
    expect(client.rpc).toHaveBeenCalledWith("set_priced_task_image", {
      p_id: 4, p_field: "result", p_image_path: `${userId}/new.png`, p_expected_image: "old.png",
    });
  });
});
