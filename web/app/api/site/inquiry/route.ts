import { NextRequest, NextResponse } from "next/server";
import { anon } from "@/lib/db";
import { siteRateLimited } from "@/lib/site-rate-limit";

export async function POST(req: NextRequest) {
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
  if (siteRateLimited(ip, "inquiry")) {
    return NextResponse.json({ error: "Too many submissions — please wait a few minutes." }, { status: 429 });
  }
  if (Number(req.headers.get("content-length") ?? 0) > 64_000 || !req.headers.get("content-length")) {
    return NextResponse.json({ error: "That is too long." }, { status: 413 });
  }
  const fd = await req.formData().catch(() => null);
  if (!fd) return NextResponse.json({ error: "Nothing was sent." }, { status: 400 });
  if (String(fd.get("website") ?? "").trim()) {
    return NextResponse.json({ ok: true }); // honeypot
  }
  const slug = String(fd.get("slug") ?? "").trim().toLowerCase();
  const kind = String(fd.get("kind") ?? "quote").trim();
  const name = String(fd.get("name") ?? "").trim();
  const company = String(fd.get("company") ?? "").trim();
  const email = String(fd.get("email") ?? "").trim();
  const phone = String(fd.get("phone") ?? "").trim();
  const lane = String(fd.get("lane") ?? "").trim();
  const message = String(fd.get("message") ?? "").trim();

  if (!slug || name.length < 2 || message.length < 5) {
    return NextResponse.json({ error: "Enter your name and inquiry details." }, { status: 400 });
  }
  if (!email && !phone) {
    return NextResponse.json({ error: "Provide an email or phone number so dispatch can reply." }, { status: 400 });
  }
  try {
    await anon(
      "select app.submit_site_inquiry($1,$2,$3,$4,$5,$6,$7,$8) id",
      [slug, kind, name, company, email, phone, lane, message],
    );
    return NextResponse.json({ ok: true });
  } catch (e) {
    // our own sentences (raise exception) may be shown; anything else is an internal detail
    const own = (e as { code?: string }).code === "P0001";
    if (!own) console.error(`[abn:site]`, (e as Error).message.split("\n")[0]);
    return NextResponse.json({ error: own ? (e as Error).message.split("\n")[0] : "That didn’t work. Please call us." }, { status: own ? 400 : 500 });
  }
}
