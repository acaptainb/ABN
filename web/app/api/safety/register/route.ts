import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { withUser } from "@/lib/db";

type Row = { company: string | null; usdot: string | null; accident_date: string; city: string | null; state: string | null; driver: string | null; truck: string | null; injuries: number; fatalities: number; hazmat_released: boolean };
// a name starting with = + - @ must not run as a formula in a spreadsheet
const cell = (v: string) => { const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

/** The DOT accident register (49 CFR 390.15(b)(1)), last 3 years. GET ?company=1 for one company. */
export async function GET(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "drivers.view", "fleet.view")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const company = req.nextUrl.searchParams.get("company");
  if (company && !/^\d{1,15}$/.test(company)) return NextResponse.json({ error: "company must be a number" }, { status: 400 });
  const rows = await withUser(u.id, async (q) => {
    const rows = await q<Row>("select * from accident_register where $1::bigint is null or entity_id = $1 order by company, accident_date, id", [company]);
    await q("select app.log_export('export_csv', null, $1::jsonb)", [JSON.stringify({ type: "accident_register", company, rows: rows.length })]);
    return rows;
  });
  const head = ["Company", "USDOT", "Date", "City or nearest town", "State", "Driver", "Truck", "Injuries", "Fatalities", "Hazardous materials released"];
  const body = rows.map((r) => [r.company ?? "", r.usdot ?? "", r.accident_date, r.city ?? "", r.state ?? "", r.driver ?? "", r.truck ?? "", String(r.injuries), String(r.fatalities), r.hazmat_released ? "Yes" : "No"]);
  return new NextResponse([head, ...body].map((r) => r.map(cell).join(",")).join("\r\n"), {
    headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "private, no-store", "content-disposition": `attachment; filename="abn-accident-register.csv"` },
  });
}
