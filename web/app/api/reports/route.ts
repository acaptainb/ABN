import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { withUser } from "@/lib/db";

const csv = (rows: Record<string, unknown>[]) => {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const s = v == null ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
    // neutralize spreadsheet formulas
    const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
};

export async function GET(req: NextRequest) {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "sign in" }, { status: 401 });
  if (!has(u, "reports.view", "finance.view")) return NextResponse.json({ error: "You don't have access to reports" }, { status: 403 });
  const p = req.nextUrl.searchParams;
  const coRaw = p.get("co");
  if (coRaw && !/^\d{1,15}$/.test(coRaw)) return NextResponse.json({ error: "Invalid company filter" }, { status: 400 });
  const co = coRaw ? Number(coRaw) : null;
  const isDate = (v: string | null): v is string => Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v));
  const from = p.get("from") ?? "1900-01-01", to = p.get("to") ?? "2999-12-31";
  if (!isDate(from) || !isDate(to)) return NextResponse.json({ error: "Invalid date range" }, { status: 400 });
  let rows: Record<string, unknown>[] = [], name = "report";
  await withUser(u.id, async (q) => {
    const type = p.get("type");
    if (type === "ifta") {
      const qd = p.get("q") ?? new Date().toISOString().slice(0, 10);
      if (!isDate(qd)) throw new Error("Invalid quarter date");
      name = `abn-ifta-${qd.slice(0, 7)}`;
      rows = await q("select state, round(miles::numeric, 1) miles, round(gps_miles::numeric, 1) gps_miles, round(gallons::numeric, 3) gallons from ifta_by_state where quarter = date_trunc('quarter', $1::date)::date order by state", [qd]);
      return;
    }
    if (type === "qb_bank") {
      name = `abn-quickbooks-bank-${from}-to-${to}`;
      rows = await q(`select to_char(t.posted_date, 'MM/DD/YYYY') as "Date", t.description || coalesce(' [' || c.name || ']', '') || coalesce(' truck ' || tr.unit_no, '') as "Description",
                             round(t.amount_cents / 100.0, 2) as "Amount", a.nickname || ' ' || a.last4 as "Account"
                        from bank_tx t join bank_accounts a on a.id = t.account_id left join categories c on c.id = t.category_id left join trucks tr on tr.id = t.truck_id
                       where t.posted_date between $1 and $2 and ($3::bigint is null or t.entity_id = $3) and not t.is_personal order by a.id, t.posted_date`, [from, to, co]);
      return;
    }
    if (type === "qb_invoices") {
      name = `abn-quickbooks-invoices-${from}-to-${to}`;
      rows = await q(`select b.invoice_number as "InvoiceNo", c.name as "Customer", to_char(b.issue_date, 'MM/DD/YYYY') as "InvoiceDate", to_char(b.due_date, 'MM/DD/YYYY') as "DueDate",
                             il.description as "ItemDescription", round(il.amount_cents / 100.0, 2) as "ItemAmount", e.short_name as "Company"
                        from invoice_balances b join invoice_lines il on il.invoice_id = b.invoice_id join customers c on c.id = b.customer_id join entities e on e.id = b.entity_id
                       where b.status <> 'void' and b.issue_date between $1 and $2 and ($3::bigint is null or b.entity_id = $3) order by b.issue_date, b.invoice_number, il.id`, [from, to, co]);
      return;
    }
    if (type === "qb_payments") {
      name = `abn-quickbooks-payments-${from}-to-${to}`;
      rows = await q(`select to_char(p.received_on, 'MM/DD/YYYY') as "Date", c.name as "Customer", round(p.amount_cents / 100.0, 2) as "Amount", p.method as "Method", p.reference as "Reference",
                             (select string_agg(i.invoice_number, ' ') from payment_allocations a join invoices i on i.id = a.invoice_id where a.payment_id = p.id) as "Invoices"
                        from customer_payments p join customers c on c.id = p.customer_id
                       where p.received_on between $1 and $2
                         and ($3::bigint is null or exists (select 1 from payment_allocations pa join invoices inv on inv.id = pa.invoice_id where pa.payment_id = p.id and inv.entity_id = $3))
                       order by p.received_on`, [from, to, co]);
      return;
    }
    if (type === "cpa") {
      name = `abn-cpa-${from}-to-${to}`;
      rows = await q(`select t.posted_date as date, a.institution || ' ' || a.last4 as account, t.description, t.payee,
                       round(t.amount_cents / 100.0, 2) as amount, c.name as category, c.kind, c.deductible_pct,
                       tr.unit_no as truck, e.short_name as company, t.is_personal as personal, t.categorized_by
                  from bank_tx t join bank_accounts a on a.id = t.account_id left join categories c on c.id = t.category_id
                  left join trucks tr on tr.id = t.truck_id left join entities e on e.id = t.entity_id
                 where t.posted_date between $1 and $2 and ($3::bigint is null or t.entity_id = $3) order by t.posted_date, t.id`, [from, to, co]);
    } else {
      const yearRaw = p.get("year");
      const year = yearRaw && /^\d{4}$/.test(yearRaw) ? Number(yearRaw) : new Date().getFullYear();
      name = `abn-pnl-${year}`;
      rows = await q(`select p.month, e.short_name company, round(gross_cents/100.0,2) gross, round(owner_pay_cents/100.0,2) owner_pay,
                       round(driver_pay_cents/100.0,2) driver_pay, round(fuel_cents/100.0,2) fuel, round(truck_payment_cents/100.0,2) truck_payments,
                       round(insurance_cents/100.0,2) insurance, round(repairs_cents/100.0,2) repairs, round((trailer_cents+other_cents)/100.0,2) trailer_and_other,
                       round(recovered_cents/100.0,2) owner_deductions, round(overhead_cents/100.0,2) overhead, round(net_cents/100.0,2) net, miles
                  from entity_month_pnl p join entities e on e.id = p.entity_id
                 where extract(year from p.month) = $1 and ($2::bigint is null or p.entity_id = $2) order by p.month, e.id`, [year, co]);
    }
  });
  await withUser(u.id, (q) =>
    q("select app.log_export($1, null, $2::jsonb)", [
      p.get("type") === "cpa" ? "export_cpa" : "export_csv",
      JSON.stringify({ type: p.get("type") ?? "pnl", file: `${name}.csv`, rows: rows.length }),
    ]),
  ).catch(() => {});
  return new NextResponse(csv(rows), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"` } });
}
