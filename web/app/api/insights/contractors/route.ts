import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { withUser } from "@/lib/db";

type Row = { company: string; full_name: string; role: string; employment_type: string | null; address: string | null; settlements: number; pay_cents: number; additions_cents: number; deductions_cents: number; net_cents: number };
const dollars = (c: number) => (c / 100).toFixed(2);
// a name starting with = + - @ must not run as a formula in a spreadsheet
const cell = (v: string) => { const s = /^[=+\-@\t\r]/.test(v) && !/^-?\d/.test(v) ? `'${v}` : v; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

/**
 * Pay per person and paying company in a calendar year, by payment date, for 1099s.
 * GET ?year=2026 → { year, rows, not_marked_paid: { settlements, net_cents } } · &format=csv → the same as a file for the accountant
 */
export async function GET(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "settlements.view") || !has(u, "reports.view", "finance.view")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const p = req.nextUrl.searchParams, year = p.get("year") ?? String(new Date().getFullYear()), file = p.get("format") === "csv";
  if (!/^20\d\d$/.test(year)) return NextResponse.json({ error: "year must look like 2026" }, { status: 400 });
  const { rows, open } = await withUser(u.id, async (q) => {
    const rows = await q<Row>("select * from contractor_year where year = $1 order by company, full_name, person_id", [Number(year)]);
    // approved but never marked paid: they're missing from every year until someone enters the payment date
    const [open] = await q<{ settlements: number; net_cents: number }>(
      "select count(*)::int settlements, coalesce(sum(net_cents), 0)::bigint net_cents from settlements where status = 'approved' and extract(year from period_end) = $1", [Number(year)]);
    if (file) await q("select app.log_export('export_csv', null, $1::jsonb)", [JSON.stringify({ type: "contractor_year", year, rows: rows.length })]);
    return { rows, open };
  });
  if (!file) return NextResponse.json({ year: Number(year), rows, not_marked_paid: open }, { headers: { "cache-control": "private, no-store" } });
  const head = ["Paying company", "Person", "Role", "Employment", "Address", "Settlements", "Pay before deductions", "Reimbursements and additions", "Deductions", "Net paid"];
  const body = rows.map((r) => [r.company, r.full_name, r.role, r.employment_type ?? "", r.address ?? "", String(r.settlements), dollars(r.pay_cents), dollars(r.additions_cents), dollars(r.deductions_cents), dollars(r.net_cents)]);
  return new NextResponse([head, ...body].map((r) => r.map(cell).join(",")).join("\r\n"), {
    headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "private, no-store", "content-disposition": `attachment; filename="abn-contractor-pay-${year}.csv"` },
  });
}
