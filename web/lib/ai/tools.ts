import "server-only";
import type { Q } from "../db";
import { runPython } from "../python";
import { checkSql, limited } from "./sql-check";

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
    name: "search_chunks",
    description: "Find what documents, emails, load notes and the drivers' Telegram group SAY: the best matching passages from contracts, insurance policies, rate confirmations, broker emails, dispatch/driver load notes, repair invoices and chat conversations. " +
      "Use it for questions about terms, coverage, instructions, email exchanges, or load notes. Write the query in English, as a question or key words; include exact numbers (load, MC, VIN, policy) if you have them. " +
      "Money totals for the business come from run_sql, not from here.",
    input_schema: { type: "object", properties: { query: { ...str, description: "What to find, in English" }, truck_unit: optStr("Only this truck's documents"), person_name: optStr("Only this person's documents") }, required: ["query", "truck_unit", "person_name"], additionalProperties: false },
  },
  {
    name: "search_documents",
    description: "List uploaded documents (rate confirmations, BOLs, insurance, registrations, licenses, receipts…) by a word in the title, type or text. Use it to find which papers exist; use search_chunks for what they say. Returns ids, titles, links and short snippets.",
    input_schema: { type: "object", properties: { query: { ...str, description: "Words to look for" }, truck_unit: optStr("Only this truck's documents"), person_name: optStr("Only this person's documents") }, required: ["query", "truck_unit", "person_name"], additionalProperties: false },
  },
  {
    name: "read_document",
    description: "Read the extracted text of one document by id (from search_documents). Scanned documents may have no text yet.",
    input_schema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"], additionalProperties: false },
  },
];

export type ToolOutcome = { content: string; rows: Record<string, unknown>[]; sources: { label: string; href: string }[]; error?: boolean };

/** Records the rows point at, so answers can link to them. */
function sourcesFrom(rows: Record<string, unknown>[]): { label: string; href: string }[] {
  const out = new Map<string, string>();
  for (const r of rows.slice(0, 40)) {
    const loadId = r.load_id ?? (r.load_number && r.id);
    if (loadId && (r.load_number || r.trip_id)) out.set(`/dispatch/loads/${loadId}`, `Load ${r.load_number ?? r.trip_id}`);
    if (r.truck_id && r.unit_no) out.set(`/trucks/${r.truck_id}`, `Truck ${r.unit_no}`);
    if (r.person_id && (r.full_name || r.driver)) out.set(`/people/${r.person_id}`, String(r.full_name ?? r.driver));
    if (r.invoice_id && r.invoice_number) out.set(`/finance/invoices/${r.invoice_id}`, `Invoice ${r.invoice_number}`);
    if (r.document_id && r.title) {
      const page = r.mime === "application/pdf" && r.page_no ? Number(r.page_no) : 0;
      out.set(`/api/documents/${r.document_id}${page ? `#page=${page}` : ""}`, `Document: ${r.title}${page ? `, page ${page}` : ""}`);
    }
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
      const problem = await checkSql(sql);
      if (problem) return { content: `Query rejected: ${problem}`, rows: [], sources: [], error: true };
      const rows = await qRead<Record<string, unknown>>(limited(sql, 200));
      return { content: JSON.stringify({ row_count: rows.length, rows }), rows, sources: sourcesFrom(rows) };
    }
    if (name === "search_chunks") {
      const [me] = await qRead<{ uid: string | number | null }>("select app.uid() uid");
      if (!me?.uid) return { content: "Not signed in.", rows: [], sources: [], error: true };
      const arg = (flag: string, v: unknown) => (v == null || v === "" ? [] : [`${flag}=${String(v).slice(0, 500)}`]);
      const r = await runPython(["search-chunks", `--query=${String(input.query ?? "").slice(0, 500)}`, ...arg("--truck", input.truck_unit), ...arg("--person", input.person_name)], Number(me.uid), 30_000);
      if (!r.ok) return { content: "Document search failed. Try search_documents.", rows: [], sources: [], error: true };
      const rows = (r.json?.passages ?? []) as Record<string, unknown>[];
      return { content: JSON.stringify({ row_count: rows.length, passages: rows }), rows, sources: sourcesFrom(rows) };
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
Rules of the data:
- month columns are the first day of the month (date). Months follow the pickup date for loads, posted date for bank, US Central date for fuel.
- Count and sum loads from valid_loads, not loads: it leaves out voided imports, corrected duplicates and loads that don't count.
- entities.active = false means a retired company, kept for history.
- Rows you can't see are simply missing: say "I don't see…", not "there is none", when it may be a permission.

Key views (prefer these; they apply ABN's business rules):
- truck_month_pnl(truck_id, unit_no, entity_id, ownership 'company'|'owner_op', month, gross_cents, owner_pay_cents, driver_pay_cents, fuel_cents, truck_payment_cents, insurance_cents, repairs_cents, trailer_cents, other_cents, recovered_cents, company_revenue_cents, company_costs_cents, truck_net_cents, eld_miles, loaded_miles, miles, diesel_gallons, mpg, loaded_pct, load_count, loads_without_driver) — diesel_gallons and mpg are tractor fuel only (no reefer fuel or DEF)
- truck_month_pnl_alloc(... same + overhead_share_cents)  — net after overhead = truck_net_cents - overhead_share_cents
- entity_month_pnl(entity_id, month, gross_cents, owner_pay_cents, driver_pay_cents, fuel_cents, truck_payment_cents, insurance_cents, repairs_cents, trailer_cents, other_cents, recovered_cents, overhead_cents, net_cents, miles, load_count)
- month_overhead(month, entity_id, overhead_cents) — costs not tied to a truck
- valid_loads(same columns as loads)
- load_profit(load_id, entity_id, truck_id, person_id, customer_id, pu_date, month, load_number, origin_city, origin_state, dest_city, dest_state, loaded_miles, revenue_cents, pay_cents, expense_cents, fuel_share_cents, revenue_status 'estimated'|'pending'|'final'|'none') — profit = revenue_cents - pay_cents - expense_cents - fuel_share_cents (fuel_share_cents is 0 on owner-operator trucks: their fuel is deducted from their settlement)
- load_pay(load_id, truck_id, entity_id, pu_date, revenue_cents, driver_pct, owner_pct, driver_pay_cents, owner_pay_cents, people_on_truck, has_fill_in) ; load_payees(load_id, person_id, role, seat, is_fill_in) — who is paid for each load
- load_chain(load_id, truck_id, pu_date, del_date, loaded_miles, revenue_cents, deadhead_miles, truck_days) — empty miles before each load
- month_in_transit_bridge(entity_id, month, booked_cents, in_transit_start_cents, in_transit_end_cents, in_transit_end_loads, delivered_cents, cash_cents, receivable_change_cents) — why booked revenue and cash differ: booked + start - end = delivered; delivered - cash = change in what customers owe
- cash_vs_booked(entity_id, month, booked_cents, cash_cents, uncollected_cents)
- invoice_balances(invoice_id, invoice_number, customer_id, entity_id, issue_date, due_date, status, total_cents, paid_cents, balance_cents, days_overdue, display_status 'draft'|'sent'|'partial'|'overdue'|'paid'|'void')
- factoring_items(id, company, entity_id, invoice_id, invoice_number, customer, amount_cents, advance_cents, fee_cents, reserve_cents, closing_fee_cents, collected_cents, reserve_paid_cents, status 'submitted'|'funded'|'settled'|'charged_back', submitted_on, funded_on, closed_on, days_out, recourse_on) — invoices sold to a factoring company; funded = broker hasn't paid the factor yet
- factoring_balances(name, open_invoices, open_cents, advanced_cents, reserve_cents, submitted_cents, fees_this_year_cents) — one row per factoring company; reserve = still coming to us. Fees are already inside month_overhead
- contractor_year(year, entity_id, company, person_id, full_name, role, employment_type, settlements, pay_cents, additions_cents, deductions_cents, net_cents) — what was paid to each person by each company in a calendar year, by payment date (for 1099s)
- budget_vs_actual(month, company, bucket 'revenue'|'driver_pay'|'owner_pay'|'fuel'|'truck_payment'|'insurance'|'repairs'|'trailer'|'other'|'overhead', budget_cents, actual_cents, left_cents, used_pct, expected_cents = month end at this pace) — only where a budget was set
- savings_by_month(month, source, cases, amount_cents, proven_cents) — money that really came back because of alerts (proven = a bank deposit or ledger entry is linked)
- broker_scorecard(customer_id, name, mc, payment_terms_days, loads, revenue_cents, invoices, invoices_paid, avg_days_to_pay, avg_days_late, paid_on_time_pct, open_cents, overdue_cents, short_pay_loads, short_pay_cents) — last 365 days
- owner_recovery(truck_id, unit_no, entity_id, month, paid_chargeable_cents, expected_recurring_cents, recovered_cents, short_cents, recovery_pct)
- person_month_cost(person_id, month, gross_cents, pay_cents, deductions_cents, additions_cents, net_cents, ledger_balance_cents)
- person_ledger_running(person_id, ts, type, amount_cents, origin, note, balance_cents)  — + means the person owes the company, - means the company owes them (origin 'escrow' = deposit held)
- truck_status_now(truck_id, unit_no, status 'on_load'|'available'|'maintenance'|'out_of_service'|'inactive', active_load_id, load_number, dispatch_status, drivers)
- truck_last_position(truck_id, unit_no, ts, lat, lon, speed_mph, heading)
- maintenance_forecast(plan_id, truck_id, unit_no, kind, title, odometer, next_due_miles, miles_left, next_due_on, days_left, status, miles_per_day, est_due_on)
- dot_file(subject 'driver'|'truck', subject_id, label, key, requirement, rule, document_id, valid_until, status 'missing'|'expired'|'due_soon'|'no_copy'|'ok'); dot_file_summary(subject, label, items, ok, missing, expired, due_soon, no_copy, next_date) — what a DOT audit would find in each driver's and truck's file
- accidents(occurred_at, city, state, truck_id, person_id, description, injuries, fatalities, dot_recordable, test_required, preventable 'undecided'|'yes'|'no', claim_status, our_cost_cents, void_reason: skip rows where it is set); roadside_inspections(inspected_on, state, truck_id, person_id, certified_on, void_reason) with inspection_violations(inspection_id, code, description, area, out_of_service, challenge); safety_by_subject(subject 'driver'|'truck', subject_id, label, accidents, recordable, preventable, inspections, clean, violations, out_of_service; last 24 months); safety_todo(label, what, rule, due_at, overdue)
- telegram_facts(happened_at, kind 'breakdown'|'repair_cost'|'delay'|'accident'|'ticket'|'detention'|'fuel'|'money'|'days_off'|'load_status'|'facility'|'other', summary, quote, truck_id, person_id, load_id, amount_cents, status): things drivers wrote in the group chat. Use status = 'approved' (checked by a person); anything else must be called unchecked. Never add their amounts to expenses
- timeline(truck_id, person_id, load_id, at, kind 'load'|'fuel'|'repair'|'accident'|'inspection'|'alert'|'telegram'|'document'|'time_off', title, detail, amount_cents, href): everything that happened with one truck or driver. Always filter by truck_id or person_id. For reading what happened, not for sums of money
- expirations(kind 'truck'|'person'|'document', ref_id, label, item, expires_on)
- ifta_by_entity(quarter, entity_id, entity, usdot, state, miles, gallons, gps_miles) — IFTA is filed per company; ifta_by_truck adds truck_id, unit_no; ifta_by_state is the whole fleet. gps_miles = part of miles taken from GPS (days without an ELD report); state 'ZZ' = outside the US
- bank_tx_lines(bank_tx_id, split_id, posted_date, description, payee, amount_cents (negative = money out), category_id, entity_id, truck_id, person_id, load_id, is_personal) — use this, not bank_tx, for money by category or truck: split payments are already divided
- data_freshness(source, latest_date, last_import) — how current each source is
Key tables:
- trucks(id, unit_no, entity_id, ownership, status, make, model, year, vin, plate, registration_expires, insurance_expires, inspection_expires, odometer, active) ; trailers(id, number, type, truck_id)
- people(id, full_name, aliases, role 'driver'|'owner', status, entity_id, phone, hire_date, license_expires, medical_card_expires, active)
- truck_assignments(truck_id, person_id, seat, pay_tier_id, start_date, end_date) ; pay_tiers(id, label, role, percent, basis, rate_cents)
- entities(id, name, short_name, usdot, mc, active) — the LLCs
- customers(id, name, kind, mc, payment_terms_days, fmcsa_status)
- loads(id, load_number, trip_id, source, customer_id, entity_id, truck_id, person_id, pu_date, del_date, origin_city, origin_state, dest_city, dest_state, loaded_miles, revenue_cents, rate_con_cents, short_pay_reason, status, dispatch_status, delivered_at, reefer_temp_f, pod_verified, pod_hold_pay)
- load_stops(load_id, seq, kind 'pickup'|'delivery', facility, city, state, appt_start, appt_end, arrived_at, departed_at, eta, risk, result, late_min)
- load_expenses(load_id, kind, amount_cents, paid_by, billable, reimburse)
- fuel_tx(truck_id, person_id, ts, merchant, city, state, product, gallons, tractor_gal, reefer_gal, def_gal, unit_price_cents, amount_cents, card_last4)
- toll_tx(truck_id, ts, agency, plaza, state, amount_cents) — detail only; the cost itself is already in the bank numbers
- categories(id, name, kind 'revenue'|'cost'|'transfer', pnl_bucket) ; recurring_costs(id, truck_id, person_id, type, amount_cents, frequency, charge_to, start_date, end_date, target_cap_cents) ; recurring_cost_taken(recurring_cost_id, taken_cents)
- settlements(id, person_id, truck_id, entity_id, period_start, period_end, gross_cents, pay_cents, additions_cents, deductions_cents, net_cents, status 'draft'|'reviewed'|'approved'|'paid'|'void', team_split) ; settlement_lines(settlement_id, type, label, load_id, amount_cents, pay_cents, confirm_state, origin)
- service_records(truck_id, kind, title, opened_on, closed_on, odometer, shop_id, cost_cents) ; shops(id, name, city, state)
- alerts(id, rule_code, severity, title, status 'open'|'explained'|'confirmed', amount_cents, truck_id, person_id, created_at) ; insights(kind, severity, title, body, amount_cents, is_estimate, status)
- documents(id, title, category, doc_type, truck_id, person_id, load_id, expires_on)
Helper functions: app.month_of(date) → first of month; app.truck_performance_cached(days) → (truck_id, unit_no, loads, revenue_cents, profit_cents, loaded_miles, deadhead_miles, deadhead_pct, busy_days, utilization_pct, profit_per_day_cents, revenue_per_mile_cents, on_time_pct).
Ordinary SQL functions (sum, avg, round, date_trunc, to_char, string_agg, window functions…) work; system tables and settings don't.
`;
