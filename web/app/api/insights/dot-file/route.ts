import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { withUser } from "@/lib/db";

/**
 * Driver and truck files for a DOT audit.
 * GET → { summary: one row per driver and truck } · ?subject=driver|truck&id=N → { items } for one of them, with the document to open
 */
export async function GET(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "drivers.view", "fleet.view")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const p = req.nextUrl.searchParams, subject = p.get("subject"), id = p.get("id"), headers = { "cache-control": "private, no-store" };
  if (subject === null && id === null) {
    const summary = await withUser(u.id, (q) => q("select * from dot_file_summary order by expired + missing desc, subject, label"));
    return NextResponse.json({ summary }, { headers });
  }
  if (!["driver", "truck"].includes(subject ?? "") || !/^\d{1,15}$/.test(id ?? "")) return NextResponse.json({ error: "subject (driver or truck) and id are needed" }, { status: 400 });
  const items = await withUser(u.id, (q) => q("select key, requirement, rule, document_id, valid_until, status from dot_file where subject = $1 and subject_id = $2 order by status = 'ok', requirement", [subject, id]));
  return items.length ? NextResponse.json({ items }, { headers }) : NextResponse.json({ error: "Not found" }, { status: 404 });
}
