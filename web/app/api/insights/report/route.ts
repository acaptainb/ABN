import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { getUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { runPython } from "@/lib/python";

/**
 * Scheduled reports. The database only returns the ones this person's role may read.
 * GET            → { reports: [{ id, kind, period_start, period_end, title, summary, created_at }] } newest first
 * GET ?id=N      → that report as a PDF (notifications link here) · &format=json → its sections, to draw on a page
 */
export async function GET(req: NextRequest) {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  const id = req.nextUrl.searchParams.get("id");
  if (id === null) {
    const reports = await withUser(u.id, (q) => q(`select id, kind, period_start::text, period_end::text, title, summary, created_at from scheduled_reports order by created_at desc, id desc limit 200`));
    return NextResponse.json({ reports }, { headers: { "cache-control": "private, no-store" } });
  }
  if (!/^\d{1,15}$/.test(id)) return NextResponse.json({ error: "id must be a number" }, { status: 400 });
  if (req.nextUrl.searchParams.get("format") === "json") {
    const [report] = await withUser(u.id, (q) => q(`select id, kind, period_start::text, period_end::text, title, summary, content, created_at from scheduled_reports where id = $1`, [id]));
    return report ? NextResponse.json(report, { headers: { "cache-control": "private, no-store" } }) : NextResponse.json({ error: "Report not found" }, { status: 404 });
  }
  const dir = await mkdtemp(path.join(tmpdir(), "abn-report-"));
  try {
    const out = path.join(dir, "report.pdf");
    const r = await runPython(["report", "--id", id, "--out", out], u.id);
    if (!r.ok) return NextResponse.json({ error: r.error ?? "failed" }, { status: r.error === "Report not found" ? 404 : 400 });
    const name = String((r.json as { title: string }).title).replace(/[^\w.-]+/g, "_");
    await withUser(u.id, (q) =>
      q("select app.log_export($1, $2::bigint, $3::jsonb)", [
        "download_report_pdf",
        Number(id),
        JSON.stringify({ title: (r.json as { title: string }).title }),
      ]),
    ).catch(() => {});
    return new NextResponse(new Uint8Array(await readFile(out)), {
      headers: { "content-type": "application/pdf", "cache-control": "private, no-store", "content-disposition": `inline; filename="${name}.pdf"` },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
