import "server-only";
import type { Q } from "../db";

// Every tool is read-only and runs as the person asking (row-level security applies),
// so the AI can never see or change more than that person could.

export type ToolDef = {
  name: string;
  description: string;
  input_schema: { type: "object"; properties: Record<string, unknown>; required: string[]; additionalProperties: false };
};

const str = { type: "string" };
const optStr = (d: string) => ({ type: ["string", "null"], description: d });

export const TOOL_DEFS: ToolDef[] = [
  {
    name: "run_sql",
    description:
      "Run ONE read-only SQL SELECT against the company database and get rows back (max 200). Use it for any number you will state — " +
      "including sums, averages, percentages and differences — so every figure in your answer comes straight from a query result. " +
      "Money columns ending in _cents are integer cents (divide by 100 for dollars). Only SELECT/WITH; no semicolons.",
    input_schema: { type: "object", properties: { sql: { ...str, description: "A single SELECT statement" }, purpose: { ...str, description: "What this query answers, in plain words" } }, required: ["sql", "purpose"], additionalProperties: false },
  },
  {
    name: "search_documents",
    description: "Search uploaded documents (rate confirmations, BOLs, insurance, registrations, licenses, receipts…) by words in the title, notes or text inside. Returns ids, titles, links and short snippets.",
    input_schema: { type: "object", properties: { query: { ...str, description: "Words to look for" }, truck_unit: optStr("Only this truck's documents"), person_name: optStr("Only this person's documents") }, required: ["query", "truck_unit", "person_name"], additionalProperties: false },
  },
  {
    name: "read_document",
    description: "Read the extracted text of one document by id (from search_documents). Scanned documents may have no text yet.",
    input_schema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"], additionalProperties: false },
  },
];

export type ToolOutcome = { content: string; rows: Record<string, unknown>[]; sources: { label: string; href: string }[]; error?: boolean };

const FORBIDDEN = /\b(set_config|current_setting|pg_[a-z_]+|dblink|lo_[a-z]+|copy|vacuum|pg_sleep|txid|nextval|setval|currval|grant|revoke|alter|drop|insert|update|delete|truncate|create|call|do|lock|listen|notify|prepare|execute|declare|refresh|security|reset|set)\b/i;
const ALLOWED_APP_FUNCS = /\bapp\.(month_of|pay_percent|assignment_on|pay_for_load)\s*\(/gi;

export function checkSql(sql: string): string | null {
  const s = sql.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ").trim();
  if (!/^(select|with)\b/i.test(s)) return "Only SELECT or WITH queries are allowed.";
  if (s.includes(";")) return "One statement only — remove semicolons.";
  if (FORBIDDEN.test(s.replace(/'[^']*'/g, "''"))) return "That query uses something not allowed (settings, system catalogs, or a write).";
  if (/\bapp\./i.test(s.replace(ALLOWED_APP_FUNCS, ""))) return "Only app.month_of, app.pay_percent, app.assignment_on and app.pay_for_load may be called.";
  return null;
}

/** Records the rows point at, so answers can link to them. */
function sourcesFrom(rows: Record<string, unknown>[]): { label: string; href: string }[] {
  const out = new Map<string, string>();
  for (const r of rows.slice(0, 40)) {
    const loadId = r.load_id ?? (r.load_number && r.id);
    if (loadId && (r.load_number || r.trip_id)) out.set(`/dispatch/loads/${loadId}`, `Load ${r.load_number ?? r.trip_id}`);
    if (r.truck_id && r.unit_no) out.set(`/trucks/${r.truck_id}`, `Truck ${r.unit_no}`);
    if (r.person_id && (r.full_name || r.driver)) out.set(`/people/${r.person_id}`, String(r.full_name ?? r.driver));
    if (r.invoice_id && r.invoice_number) out.set(`/finance/invoices/${r.invoice_id}`, `Invoice ${r.invoice_number}`);
    if (r.document_id && r.title) out.set(`/api/documents/${r.document_id}`, `Document: ${r.title}`);
  }
  return [...out].map(([href, label]) => ({ href, label }));
}

export async function runTool(qRead: Q, name: string, input: Record<string, unknown>): Promise<ToolOutcome> {
  // each lookup in its own savepoint: one failed query doesn't poison the rest of the conversation
  await qRead("savepoint abn_ai_tool");
  try {
    const out = await runToolInner(qRead, name, input);
    await qRead("release savepoint abn_ai_tool");
    return out;
  } catch (e) {
    await qRead("rollback to savepoint abn_ai_tool").catch(() => {});
    return { content: `Error: ${(e as Error).message.split("\n")[0]}`, rows: [], sources: [], error: true };
  }
}

async function runToolInner(qRead: Q, name: string, input: Record<string, unknown>): Promise<ToolOutcome> {
  {
    if (name === "run_sql") {
      const sql = String(input.sql ?? "");
      const problem = checkSql(sql);
      if (problem) return { content: `Query rejected: ${problem}`, rows: [], sources: [], error: true };
      const rows = await qRead<Record<string, unknown>>(`select * from (${sql}) abn_ai_q limit 200`);
      return { content: JSON.stringify({ row_count: rows.length, rows }), rows, sources: sourcesFrom(rows) };
    }
    if (name === "search_documents") {
      const rows = await qRead<Record<string, unknown>>(
        `select d.id document_id, d.title, d.category, d.doc_type, d.expires_on, t.unit_no, p.full_name,
                left(regexp_replace(coalesce(d.text_content, ''), '\\s+', ' ', 'g'), 300) snippet
           from documents d left join trucks t on t.id = d.truck_id left join people p on p.id = d.person_id
          where not d.archived
            and (d.title ilike '%' || $1 || '%' or d.notes ilike '%' || $1 || '%' or d.text_content ilike '%' || $1 || '%' or d.doc_type ilike '%' || $1 || '%')
            and ($2::text is null or t.unit_no = $2) and ($3::text is null or p.full_name ilike '%' || $3 || '%')
          order by d.created_at desc limit 20`,
        [String(input.query ?? ""), input.truck_unit ?? null, input.person_name ?? null]);
      return { content: JSON.stringify({ row_count: rows.length, rows }), rows, sources: sourcesFrom(rows) };
    }
    if (name === "read_document") {
      const rows = await qRead<Record<string, unknown>>(
        "select id document_id, title, doc_type, expires_on, left(coalesce(text_content, ''), 12000) text from documents where id = $1", [Number(input.id)]);
      if (!rows.length) return { content: "No document with that id (or you can't see it).", rows: [], sources: [], error: true };
      return { content: JSON.stringify(rows[0]), rows, sources: sourcesFrom(rows) };
    }
    return { content: `Unknown tool ${name}`, rows: [], sources: [], error: true };
  }
}

/** What the AI is told about the database (views first: they already apply the business rules). */
export const SCHEMA_GUIDE = `
Key views (prefer these; they apply ABN's business rules):
- truck_month_pnl(truck_id, unit_no, entity_id, ownership, month date, gross_cents, owner_pay_cents, driver_pay_cents, fuel_cents, truck_payment_cents, insurance_cents, repairs_cents, trailer_cents, other_cents, recovered_cents, company_revenue_cents, company_costs_cents, truck_net_cents, eld_miles, loaded_miles, miles, diesel_gallons, mpg, load_count)
- truck_month_pnl_alloc(... same + overhead_share_cents)  — net after overhead = truck_net_cents - overhead_share_cents
- entity_month_pnl(entity_id, month, gross_cents, owner_pay_cents, driver_pay_cents, fuel_cents, truck_payment_cents, insurance_cents, repairs_cents, trailer_cents, other_cents, recovered_cents, overhead_cents, net_cents, miles, load_count)
- load_profit(load_id, entity_id, truck_id, person_id, customer_id, pu_date, month, load_number, origin_city, origin_state, dest_city, dest_state, loaded_miles, revenue_cents, pay_cents, expense_cents, fuel_share_cents, revenue_status 'estimated'|'pending'|'final')
- invoice_balances(invoice_id, invoice_number, customer_id, entity_id, issue_date, due_date, status, total_cents, paid_cents, balance_cents, days_overdue, display_status 'draft'|'sent'|'partial'|'overdue'|'paid'|'void')
- owner_recovery(truck_id, unit_no, month, paid_chargeable_cents, expected_recurring_cents, recovered_cents, short_cents, recovery_pct)
- truck_status_now(truck_id, unit_no, status 'on_load'|'available'|'maintenance'|'out_of_service'|'inactive', active_load_id, load_number, dispatch_status, drivers)
- expirations(kind 'truck'|'person'|'document', ref_id, label, item, expires_on)
- ifta_by_state(quarter, state, miles, gallons)
- person_ledger_running(person_id, ts, type, amount_cents, balance_cents)  — + means the person owes the company
Key tables:
- trucks(id, unit_no, entity_id, ownership, status, make, model, year, vin, registration_expires, insurance_expires, inspection_expires, odometer, active)
- people(id, full_name, aliases, role 'driver'|'owner', status, entity_id, phone, license_expires, medical_card_expires, active)
- truck_assignments(truck_id, person_id, seat, pay_tier_id, start_date, end_date)
- entities(id, name, short_name) — the LLCs
- customers(id, name, kind, mc, payment_terms_days)
- loads(id, load_number, trip_id, source, customer_id, entity_id, truck_id, person_id, pu_date, del_date, origin_city, origin_state, dest_city, dest_state, loaded_miles, revenue_cents, status, dispatch_status, delivered_at)
- load_stops(load_id, seq, kind, city, state, appt_start, appt_end, arrived_at, departed_at)
- load_expenses(load_id, kind, amount_cents, paid_by, billable, reimburse)
- fuel_tx(truck_id, person_id, ts, merchant, city, state, product, gallons, amount_cents, card_last4)
- bank_tx(posted_date, description, payee, amount_cents (negative = money out), category_id, truck_id, entity_id, is_personal) ; categories(id, name, kind, pnl_bucket)
- settlements(id, person_id, truck_id, period_start, period_end, gross_cents, pay_cents, deductions_cents, net_cents, status) ; settlement_lines
- alerts(id, rule_code, severity, title, status 'open'|'explained'|'confirmed', amount_cents, truck_id, person_id, created_at)
- documents(id, title, category, doc_type, truck_id, person_id, load_id, expires_on)
Allowed helper functions: app.month_of(date) → first of month.
`;
