/** Friendly short label from a User-Agent header for the Account -> Signed-in devices list. */
export function describeDevice(ua: string | null | undefined): string {
  const s = (ua ?? "").trim();
  if (!s) return "Unknown browser";

  let browser = "Browser";
  if (/Edg\//i.test(s)) browser = "Edge";
  else if (/Chrome|CriOS/i.test(s) && !/Chromium/i.test(s)) browser = "Chrome";
  else if (/Firefox|FxiOS/i.test(s)) browser = "Firefox";
  else if (/Safari/i.test(s) && !/Chrome|CriOS|Edg/i.test(s)) browser = "Safari";
  else if (/curl/i.test(s)) browser = "curl";

  let os = "";
  if (/iPhone|iPad|iOS/i.test(s)) os = "iOS";
  else if (/Android/i.test(s)) os = "Android";
  else if (/Mac OS X|Macintosh/i.test(s)) os = "macOS";
  else if (/Windows/i.test(s)) os = "Windows";
  else if (/Linux/i.test(s)) os = "Linux";

  return os ? `${browser} on ${os}` : browser;
}
