import { NextRequest, NextResponse } from "next/server";
import { getUser } from "@/lib/auth";
import { withUser } from "@/lib/db";

const csv = (rows: Record<string, unknown>[]) => {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const s = v == null ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
    // neutralize spreadsheet formulas
    const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
};

export async function GET(req: NextRequest) {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "sign in" }, { status: 401 });
  const p = req.nextUrl.searchParams;
  const co = p.get("co") ? Number(p.get("co")) : null;
  let rows: Record<string, unknown>[] = [], name = "report";
  await withUser(u.id, async (q) => {
    if (p.get("type") === "cpa") {
      const from = p.get("from") ?? "1900-01-01", to = p.get("to") ?? "2999-12-31";
      name = `abn-cpa-${from}-to-${to}`;
      rows = await q(`select t.posted_date as date, a.institution || ' ' || a.last4 as account, t.description, t.payee,
                       round(t.amount_cents / 100.0, 2) as amount, c.name as category, c.kind, c.deductible_pct,
                       tr.unit_no as truck, e.short_name as company, t.is_personal as personal, t.categorized_by
                  from bank_tx t join bank_accounts a on a.id = t.account_id left join categories c on c.id = t.category_id
                  left join trucks tr on tr.id = t.truck_id left join entities e on e.id = t.entity_id
                 where t.posted_date between $1 and $2 and ($3::bigint is null or t.entity_id = $3) order by t.posted_date, t.id`, [from, to, co]);
    } else {
      const year = Number(p.get("year") ?? new Date().getFullYear());
      name = `abn-pnl-${year}`;
      rows = await q(`select p.month, e.short_name company, round(gross_cents/100.0,2) gross, round(owner_pay_cents/100.0,2) owner_pay,
                       round(driver_pay_cents/100.0,2) driver_pay, round(fuel_cents/100.0,2) fuel, round(truck_payment_cents/100.0,2) truck_payments,
                       round(insurance_cents/100.0,2) insurance, round(repairs_cents/100.0,2) repairs, round((trailer_cents+other_cents)/100.0,2) trailer_and_other,
                       round(recovered_cents/100.0,2) owner_deductions, round(overhead_cents/100.0,2) overhead, round(net_cents/100.0,2) net, miles
                  from entity_month_pnl p join entities e on e.id = p.entity_id
                 where extract(year from p.month) = $1 and ($2::bigint is null or p.entity_id = $2) order by p.month, e.id`, [year, co]);
    }
  });
  return new NextResponse(csv(rows), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"` } });
}
