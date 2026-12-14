import { NextRequest, NextResponse } from "next/server";
import { anon } from "@/lib/db";
import { siteRateLimited } from "@/lib/site-rate-limit";

export async function POST(req: NextRequest) {
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
  if (siteRateLimited(ip, "apply")) {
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
  const fullName = String(fd.get("full_name") ?? "").trim();
  const phone = String(fd.get("phone") ?? "").trim();
  const email = String(fd.get("email") ?? "").trim();
  const cdlNumber = String(fd.get("cdl_number") ?? "").trim();
  const cdlState = String(fd.get("cdl_state") ?? "").trim().toUpperCase().slice(0, 2);
  const yearsRaw = String(fd.get("years_exp") ?? "").trim();
  const yearsExp = yearsRaw && /^\d{1,2}$/.test(yearsRaw) ? Number(yearsRaw) : null;
  const teamPref = String(fd.get("team_pref") ?? "solo").trim();
  const homeCity = String(fd.get("home_city") ?? "").trim();
  const homeState = String(fd.get("home_state") ?? "").trim().toUpperCase().slice(0, 2);
  const notes = String(fd.get("notes") ?? "").trim();

  if (!slug || fullName.length < 2 || phone.length < 7) {
    return NextResponse.json({ error: "Enter your full name and phone number." }, { status: 400 });
  }
  try {
    await anon(
      "select app.submit_driver_application($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) id",
      [slug, fullName, phone, email, cdlNumber, cdlState, yearsExp, teamPref, homeCity, homeState, notes],
    );
    return NextResponse.json({ ok: true });
  } catch (e) {
    // our own sentences (raise exception) may be shown; anything else is an internal detail
    const own = (e as { code?: string }).code === "P0001";
    if (!own) console.error(`[abn:site]`, (e as Error).message.split("\n")[0]);
    return NextResponse.json({ error: own ? (e as Error).message.split("\n")[0] : "That didn’t work. Please call us." }, { status: own ? 400 : 500 });
  }
}
