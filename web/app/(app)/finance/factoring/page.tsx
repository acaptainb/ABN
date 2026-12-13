import { db, has } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";
import {
  FactoringClient,
  type BankDeposit,
  type EligibleInvoice,
  type FactorCompanyBalance,
  type FactorItem,
} from "./FactoringClient";

export const metadata = { title: "Factoring" };

export default async function FactoringPage() {
  const data = await db(async (q, u) => {
    const companies = await q<FactorCompanyBalance>(
      `select company_id, name, advance_pct::float8, fee_pct::float8, recourse_days::int, active,
              open_invoices::int, open_cents::bigint, advanced_cents::bigint, reserve_cents::bigint,
              submitted_cents::bigint, fees_this_year_cents::bigint
         from factoring_balances
        order by active desc, name`,
    );

    const items = await q<FactorItem>(
      `select id, batch_id, company_id, company, invoice_id, invoice_number, customer,
              amount_cents, advance_cents, fee_cents, reserve_cents, closing_fee_cents,
              collected_cents, reserve_paid_cents, status,
              submitted_on::text, funded_on::text, closed_on::text, note,
              days_out::int, recourse_on::text, paid_to_us::bigint
         from factoring_items
        order by case status when 'submitted' then 0 when 'funded' then 1 else 2 end,
                 submitted_on desc, id desc
        limit 300`,
    );

    const eligibleInvoices = await q<EligibleInvoice>(
      `select b.invoice_id, b.invoice_number, c.name as customer,
              b.issue_date::text as issued_on, b.due_date::text as due_on, b.balance_cents::bigint
         from invoice_balances b
         join customers c on c.id = b.customer_id
        where b.status = 'sent'
          and b.balance_cents > 0
          and not exists (
            select 1 from factoring_items fi
             where fi.invoice_id = b.invoice_id and fi.status in ('submitted', 'funded')
          )
        order by b.issue_date desc, b.invoice_id desc
        limit 200`,
    );

    const deposits = await q<BankDeposit>(
      `select id, posted_date::text, amount_cents, description
         from bank_tx
        where amount_cents > 0 and not is_personal
        order by posted_date desc, id desc
        limit 100`,
    );

    return { u, companies, items, eligibleInvoices, deposits };
  }, "finance.view");

  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());

  return (
    <>
      <PageHeader title="Factoring" showFilters={false} />
      <p className="muted" style={{ marginTop: -8 }}>
        Submit open invoices to a factoring company, log wire funding, and track reserve releases or recourse charge-backs.
      </p>
      <FactoringClient
        companies={data.companies}
        items={data.items}
        eligibleInvoices={data.eligibleInvoices}
        deposits={data.deposits}
        canEdit={has(data.u, "finance.edit")}
        today={today}
      />
    </>
  );
}
