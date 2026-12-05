export type DeviceInfo = { os: string; browser: string; kind: "Máy tính" | "Điện thoại" | "Máy tính bảng"; model: string | null };

export function parseUserAgent(ua: string, model: string | null = null): DeviceInfo {
  let os = "Không rõ";
  if (/Windows NT 1[01]/.test(ua)) os = "Windows";
  else if (/Windows/.test(ua)) os = "Windows";
  else if (/Android/.test(ua)) os = "Android";
  else if (/iPhone|iPad|iPod/.test(ua)) os = "iOS";
  else if (/Mac OS X|Macintosh/.test(ua)) os = "macOS";
  else if (/CrOS/.test(ua)) os = "ChromeOS";
  else if (/Linux/.test(ua)) os = "Linux";

  let browser = "Trình duyệt khác";
  if (/Edg(e|A|iOS)?\//.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/.test(ua)) browser = "Opera";
  else if (/Firefox\/|FxiOS\//.test(ua)) browser = "Firefox";
  else if (/CocoaiOS|Chrome\/|CriOS\//.test(ua)) browser = "Chrome";
  else if (/Safari\//.test(ua)) browser = "Safari";

  const tablet = /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua));
  const phone = !tablet && /iPhone|iPod|Android.+Mobile|Mobile/.test(ua);
  return { os, browser, kind: tablet ? "Máy tính bảng" : phone ? "Điện thoại" : "Máy tính", model: model?.trim() || null };
}

// Browsers cannot read a machine's hostname, so each browser gets a short stable code to tell devices apart.
export function formatDeviceLabel(info: DeviceInfo, code: string): string {
  const head = info.model ? `${info.model} (${info.os})` : `${info.kind} ${info.os}`;
  return `${head} · ${info.browser} · #${code}`;
}

function deviceCode(): string {
  const key = "drikapex.deviceCode";
  try {
    const saved = window.localStorage.getItem(key);
    if (saved && /^[A-Z0-9]{4}$/.test(saved)) return saved;
    const code = Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[byte % 32]).join("");
    window.localStorage.setItem(key, code);
    return code;
  } catch {
    return "0000";
  }
}

type UserAgentData = { getHighEntropyValues?: (hints: string[]) => Promise<{ model?: string }> };

export async function describeDevice(): Promise<string> {
  if (typeof navigator === "undefined") return "Không rõ thiết bị";
  let model: string | null = null;
  try {
    const data = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData;
    model = (await data?.getHighEntropyValues?.(["model"]))?.model || null;
  } catch { /* model is optional */ }
  return formatDeviceLabel(parseUserAgent(navigator.userAgent, model), deviceCode());
}
