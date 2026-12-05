import { describe, expect, it } from "vitest";
import { formatDeviceLabel, parseUserAgent } from "../lib/device-info";

describe("device info", () => {
  it("detects desktop Chrome on Windows", () => {
    const info = parseUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36");
    expect(info).toMatchObject({ os: "Windows", browser: "Chrome", kind: "Máy tính" });
  });

  it("detects Edge before Chrome and phones with a model", () => {
    expect(parseUserAgent("Mozilla/5.0 (Windows NT 10.0) Chrome/126 Safari/537 Edg/126").browser).toBe("Edge");
    const phone = parseUserAgent("Mozilla/5.0 (Linux; Android 14; SM-S918B) Chrome/126 Mobile Safari/537", "SM-S918B");
    expect(phone).toMatchObject({ os: "Android", kind: "Điện thoại", model: "SM-S918B" });
    expect(formatDeviceLabel(phone, "AB12")).toBe("SM-S918B (Android) · Chrome · #AB12");
  });

  it("detects iPad as a tablet", () => {
    expect(parseUserAgent("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Safari/605").kind).toBe("Máy tính bảng");
  });
});
