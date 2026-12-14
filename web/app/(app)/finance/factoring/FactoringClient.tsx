"use client";

import * as React from "react";
import Link from "next/link";
import { useActionState, useState, useMemo } from "react";
import { date, moneyExact, num } from "@/lib/format";
import {
  factorCancel,
  factorChargeBack,
  factorFund,
  factorSettle,
  factorSubmit,
  type FactorActionState,
} from "./actions";

export type FactorCompanyBalance = {
  company_id: number;
  name: string;
  advance_pct: number;
  fee_pct: number;
  recourse_days: number | null;
  active: boolean;
  open_invoices: number;
  open_cents: number;
  advanced_cents: number;
  reserve_cents: number;
  submitted_cents: number;
  fees_this_year_cents: number;
};

export type FactorItem = {
  id: number;
  batch_id: number;
  company_id: number;
  company: string;
  invoice_id: number;
  invoice_number: string;
  customer: string;
  amount_cents: number;
  advance_cents: number;
  fee_cents: number;
  reserve_cents: number;
  closing_fee_cents: number;
  collected_cents: number | null;
  reserve_paid_cents: number | null;
  status: "submitted" | "funded" | "settled" | "charged_back";
  submitted_on: string;
  funded_on: string | null;
  closed_on: string | null;
  note: string | null;
  days_out: number | null;
  recourse_on: string | null;
  paid_to_us: boolean;
};

export type EligibleInvoice = {
  invoice_id: number;
  invoice_number: string;
  customer: string;
  issued_on: string;
  due_on: string | null;
  balance_cents: number;
};

export type BankDeposit = {
  id: number;
  posted_date: string;
  amount_cents: number;
  description: string | null;
};

const INITIAL: FactorActionState = {};

const STATUS_LABEL: Record<FactorItem["status"], string> = {
  submitted: "Submitted",
  funded: "Funded",
  settled: "Settled",
  charged_back: "Charged back",
};

const STATUS_CLASS: Record<FactorItem["status"], string> = {
  submitted: "badge",
  funded: "badge ok",
  settled: "badge",
  charged_back: "badge err",
};

export function FactoringClient({
  companies,
  items,
  eligibleInvoices,
  deposits,
  canEdit,
  today,
}: {
  companies: FactorCompanyBalance[];
  items: FactorItem[];
  eligibleInvoices: EligibleInvoice[];
  deposits: BankDeposit[];
  canEdit: boolean;
  today: string;
}) {
  const [submitState, submitAction, submitPending] = useActionState(factorSubmit, INITIAL);
  const [cancelState, cancelAction, cancelPending] = useActionState(factorCancel, INITIAL);
  const [fundState, fundAction, fundPending] = useActionState(factorFund, INITIAL);
  const [settleState, settleAction, settlePending] = useActionState(factorSettle, INITIAL);
  const [cbState, cbAction, cbPending] = useActionState(factorChargeBack, INITIAL);

  const activeCompanies = useMemo(() => companies.filter((c) => c.active), [companies]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>(
    activeCompanies[0] ? String(activeCompanies[0].company_id) : "",
  );
  const [selectedInvoices, setSelectedInvoices] = useState<number[]>([]);
  const [statusFilter, setStatusFilter] = useState<"open" | "all" | FactorItem["status"]>("open");
  const [activeActionRow, setActiveActionRow] = useState<{ id: number; mode: "settle" | "charge_back" } | null>(null);

  const latestFeedback = [submitState, cancelState, fundState, settleState, cbState].find(
    (s) => s.ok || s.error,
  );

  const selectedCompany = useMemo(
    () => companies.find((c) => String(c.company_id) === selectedCompanyId),
    [companies, selectedCompanyId],
  );

  const selectedTotalCents = useMemo(
    () =>
      eligibleInvoices
        .filter((inv) => selectedInvoices.includes(inv.invoice_id))
        .reduce((acc, inv) => acc + inv.balance_cents, 0),
    [eligibleInvoices, selectedInvoices],
  );

  const previewAdvanceCents = selectedCompany
    ? Math.round((selectedTotalCents * selectedCompany.advance_pct) / 100)
    : 0;
  const previewFeeCents = selectedCompany
    ? Math.round((selectedTotalCents * selectedCompany.fee_pct) / 100)
    : 0;
  const previewReserveCents = Math.max(0, selectedTotalCents - previewAdvanceCents - previewFeeCents);

  const submittedBatches = useMemo(() => {
    const map = new Map<
      number,
      {
        batch_id: number;
        company: string;
        submitted_on: string;
        items: FactorItem[];
        total_cents: number;
        expected_net_cents: number;
      }
    >();
    for (const item of items) {
      if (item.status !== "submitted") continue;
      let b = map.get(item.batch_id);
      if (!b) {
        b = {
          batch_id: item.batch_id,
          company: item.company,
          submitted_on: item.submitted_on,
          items: [],
          total_cents: 0,
          expected_net_cents: 0,
        };
        map.set(item.batch_id, b);
      }
      b.items.push(item);
      b.total_cents += item.amount_cents;
      b.expected_net_cents += item.advance_cents;
    }
    return [...map.values()].sort((a, b) => b.batch_id - a.batch_id);
  }, [items]);

  const filteredItems = useMemo(() => {
    if (statusFilter === "all") return items;
    if (statusFilter === "open") return items.filter((i) => i.status === "submitted" || i.status === "funded");
    return items.filter((i) => i.status === statusFilter);
  }, [items, statusFilter]);

  function toggleInvoice(id: number) {
    setSelectedInvoices((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  return (
    <div className="stack">
      {latestFeedback?.error && <div className="error">{latestFeedback.error}</div>}
      {latestFeedback?.ok && <div className="success">{latestFeedback.ok}</div>}

      <div className="panel">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <h2>Factoring companies</h2>
          <Link className="btn small" href="/admin/factoring-companies">
            Manage companies
          </Link>
        </div>
        {companies.length === 0 ? (
          <div className="empty mt">
            <b>No factoring companies configured</b>
            Add a factor in <Link href="/admin/factoring-companies">Admin → Factoring companies</Link> to submit invoices.
          </div>
        ) : (
          <div className="grid mt" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
            {companies.map((c) => (
              <div key={c.company_id} className="panel" style={{ padding: 14, margin: 0 }}>
                <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
                  <strong>{c.name}</strong>
                  <span className="badge small">
                    {num(c.advance_pct, 1)}% adv · {num(c.fee_pct, 2)}% fee · {c.recourse_days != null ? `${c.recourse_days}d` : "non-recourse"}
                  </span>
                </div>
                <div className="small muted mt" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                  <div>Open invoices: <b>{c.open_invoices}</b></div>
                  <div>Pending: <b>{moneyExact(c.submitted_cents)}</b></div>
                  <div>Advanced: <b>{moneyExact(c.advanced_cents)}</b></div>
                  <div>Reserve held: <b>{moneyExact(c.reserve_cents)}</b></div>
                  <div>Fees YTD: <b>{moneyExact(c.fees_this_year_cents)}</b></div>
                  <div>Status: <b>{c.active ? "Active" : "Inactive"}</b></div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {canEdit && activeCompanies.length > 0 && (
        <div className="panel">
          <h2>Submit invoices to factor</h2>
          {eligibleInvoices.length === 0 ? (
            <p className="muted mt">No open sent invoices are currently eligible for factoring.</p>
          ) : (
            <form action={submitAction} className="stack mt">
              <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
                <div className="field" style={{ minWidth: 220 }}>
                  <label htmlFor="fc-company">Factoring company</label>
                  <select
                    id="fc-company"
                    name="company_id"
                    value={selectedCompanyId}
                    onChange={(e) => setSelectedCompanyId(e.target.value)}
                    required
                  >
                    {activeCompanies.map((c) => (
                      <option key={c.company_id} value={c.company_id}>
                        {c.name} ({num(c.advance_pct, 1)}% adv / {num(c.fee_pct, 2)}% fee)
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="fc-submitted">Submitted on</label>
                  <input id="fc-submitted" type="date" name="submitted_on" defaultValue={today} required />
                </div>
              </div>

              <table>
                <thead>
                  <tr>
                    <th style={{ width: 32 }}></th>
                    <th>Invoice</th>
                    <th>Customer</th>
                    <th>Issued</th>
                    <th>Due</th>
                    <th className="num">Open balance</th>
                  </tr>
                </thead>
                <tbody>
                  {eligibleInvoices.map((inv) => {
                    const checked = selectedInvoices.includes(inv.invoice_id);
                    return (
                      <tr key={inv.invoice_id}>
                        <td>
                          <input
                            type="checkbox"
                            name="invoice_id"
                            value={inv.invoice_id}
                            checked={checked}
                            onChange={() => toggleInvoice(inv.invoice_id)}
                            aria-label={`Select invoice ${inv.invoice_number}`}
                          />
                        </td>
                        <td>
                          <Link href={`/finance/invoices/${inv.invoice_id}`}>{inv.invoice_number}</Link>
                        </td>
                        <td>{inv.customer}</td>
                        <td className="small">{date(inv.issued_on)}</td>
                        <td className="small muted">{inv.due_on ? date(inv.due_on) : "—"}</td>
                        <td className="num">{moneyExact(inv.balance_cents)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
                <div className="small muted">
                  Selected ({selectedInvoices.length}): <b>{moneyExact(selectedTotalCents)}</b>
                  {selectedInvoices.length > 0 && selectedCompany && (
                    <>
                      {" "}· Est. advance <b>{moneyExact(previewAdvanceCents)}</b> · Fee{" "}
                      <b>{moneyExact(previewFeeCents)}</b> · Net wire{" "}
                      <b>{moneyExact(previewAdvanceCents)}</b> · Reserve{" "}
                      <b>{moneyExact(previewReserveCents)}</b>
                    </>
                  )}
                </div>
                <button className="primary" disabled={submitPending || selectedInvoices.length === 0}>
                  {submitPending ? "Submitting…" : "Submit factoring batch"}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {submittedBatches.length > 0 && (
        <div className="panel">
          <h2>Unfunded batches awaiting wire</h2>
          <div className="stack mt">
            {submittedBatches.map((batch) => (
              <div key={batch.batch_id} className="panel" style={{ padding: 14, margin: 0 }}>
                <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <div>
                    <strong>Batch #{batch.batch_id}</strong> · {batch.company} · submitted {date(batch.submitted_on)} ·{" "}
                    {batch.items.length} invoice{batch.items.length === 1 ? "" : "s"} ({moneyExact(batch.total_cents)}, est. wire{" "}
                    <b>{moneyExact(batch.expected_net_cents)}</b>)
                  </div>
                  {canEdit && (
                    <form action={cancelAction}>
                      <input type="hidden" name="batch_id" value={batch.batch_id} />
                      <button className="btn small" disabled={cancelPending}>
                        Cancel batch
                      </button>
                    </form>
                  )}
                </div>
                <div className="small muted mt">
                  Invoices: {batch.items.map((i) => i.invoice_number).join(", ")}
                </div>
                {canEdit && (
                  <form action={fundAction} className="row mt" style={{ gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
                    <input type="hidden" name="batch_id" value={batch.batch_id} />
                    <div className="field">
                      <label>Funded on</label>
                      <input type="date" name="funded_on" defaultValue={today} required />
                    </div>
                    <div className="field">
                      <label>Other wire/ACH fees ($)</label>
                      <input name="other_fees" inputMode="decimal" placeholder="0.00" defaultValue="0.00" />
                    </div>
                    <div className="field" style={{ minWidth: 260 }}>
                      <label>Match bank deposit (optional)</label>
                      <select name="bank_tx_id" defaultValue="">
                        <option value="">None (record cash later / manual)</option>
                        {deposits.map((tx) => (
                          <option key={tx.id} value={tx.id}>
                            {tx.posted_date} · {moneyExact(tx.amount_cents)} · {(tx.description ?? "Deposit").slice(0, 42)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button className="primary" disabled={fundPending}>
                      {fundPending ? "Funding…" : "Mark funded"}
                    </button>
                  </form>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="panel">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <h2>Factored invoices</h2>
          <div className="row" style={{ gap: 6 }}>
            {(
              [
                ["open", "Open"],
                ["funded", "Funded"],
                ["submitted", "Submitted"],
                ["settled", "Settled"],
                ["charged_back", "Charged back"],
                ["all", "All"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={statusFilter === val ? "btn small primary" : "btn small"}
                onClick={() => setStatusFilter(val)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filteredItems.length === 0 ? (
          <div className="empty mt">
            <b>No factored invoices match this filter</b>
            Submitted batches and funded invoices will appear here.
          </div>
        ) : (
          <div className="mt" style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Customer</th>
                <th>Factor</th>
                <th>Status</th>
                <th className="num">Face</th>
                <th className="num">Advance</th>
                <th className="num">Reserve</th>
                <th className="num">Fees</th>
                <th>Direct payment</th>
                <th>Dates / Recourse</th>
                {canEdit && <th></th>}
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item) => {
                const recoursePast = item.status === "funded" && item.recourse_on != null && item.recourse_on <= today;
                const isEditing = activeActionRow?.id === item.id;
                return (
                  <React.Fragment key={item.id}>
                    <tr>
                      <td>
                        <Link href={`/finance/invoices/${item.invoice_id}`}>{item.invoice_number}</Link>
                        <div className="small muted">Batch #{item.batch_id}</div>
                      </td>
                      <td>{item.customer}</td>
                      <td className="small">{item.company}</td>
                      <td>
                        <span className={STATUS_CLASS[item.status]}>{STATUS_LABEL[item.status]}</span>
                        {item.status === "funded" && (
                          <div className={`small ${recoursePast ? "neg" : "muted"}`}>
                            {item.days_out ?? 0}d out {item.recourse_on == null ? "(non-recourse)" : recoursePast ? "(past recourse)" : `(recourse ${date(item.recourse_on)})`}
                          </div>
                        )}
                        {item.note && <div className="small muted">{item.note}</div>}
                      </td>
                      <td className="num">{moneyExact(item.amount_cents)}</td>
                      <td className="num">{moneyExact(item.advance_cents)}</td>
                      <td className="num">{moneyExact(item.reserve_cents)}</td>
                      <td className="num">{moneyExact(item.fee_cents + item.closing_fee_cents)}</td>
                      <td>
                        {item.paid_to_us ? <span className="badge err">Paid to us by mistake?</span> : <span className="muted small">—</span>}
                      </td>
                      <td className="small muted">
                        Sub {date(item.submitted_on)}
                        {item.funded_on && <> · Fund {date(item.funded_on)}</>}
                        {item.closed_on && <> · Close {date(item.closed_on)}</>}
                      </td>
                      {canEdit && (
                        <td className="num">
                          {item.status === "funded" && (
                            <div className="row" style={{ gap: 4, justifyContent: "flex-end" }}>
                              <button
                                type="button"
                                className="btn small"
                                onClick={() =>
                                  setActiveActionRow(
                                    isEditing && activeActionRow?.mode === "settle"
                                      ? null
                                      : { id: item.id, mode: "settle" },
                                  )
                                }
                              >
                                Settle
                              </button>
                              <button
                                type="button"
                                className="btn small"
                                onClick={() =>
                                  setActiveActionRow(
                                    isEditing && activeActionRow?.mode === "charge_back"
                                      ? null
                                      : { id: item.id, mode: "charge_back" },
                                  )
                                }
                              >
                                Charge back
                              </button>
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                    {canEdit && isEditing && activeActionRow?.mode === "settle" && (
                      <tr>
                        <td colSpan={11}>
                          <form action={settleAction} className="row" style={{ gap: 10, alignItems: "flex-end", flexWrap: "wrap", padding: "6px 0" }}>
                            <input type="hidden" name="item_id" value={item.id} />
                            <div className="field">
                              <label>Settled on</label>
                              <input type="date" name="closed_on" defaultValue={today} required />
                            </div>
                            <div className="field">
                              <label>Broker collected ($ optional)</label>
                              <input name="collected" inputMode="decimal" placeholder={(item.amount_cents / 100).toFixed(2)} />
                            </div>
                            <div className="field">
                              <label>Reserve released ($ optional)</label>
                              <input
                                name="reserve_paid"
                                inputMode="decimal"
                                placeholder={(item.reserve_cents / 100).toFixed(2)}
                              />
                            </div>
                            <button className="primary small" disabled={settlePending}>
                              {settlePending ? "Saving…" : "Confirm settle"}
                            </button>
                            <button type="button" className="btn small" onClick={() => setActiveActionRow(null)}>
                              Cancel
                            </button>
                          </form>
                        </td>
                      </tr>
                    )}
                    {canEdit && isEditing && activeActionRow?.mode === "charge_back" && (
                      <tr>
                        <td colSpan={11}>
                          <form action={cbAction} className="row" style={{ gap: 10, alignItems: "flex-end", flexWrap: "wrap", padding: "6px 0" }}>
                            <input type="hidden" name="item_id" value={item.id} />
                            <div className="field">
                              <label>Charged back on</label>
                              <input type="date" name="closed_on" defaultValue={today} required />
                            </div>
                            <div className="field">
                              <label>Extra fee ($)</label>
                              <input name="extra_fee" inputMode="decimal" defaultValue="0.00" />
                            </div>
                            <div className="field" style={{ minWidth: 220 }}>
                              <label>Reason / note</label>
                              <input name="note" placeholder="Broker past recourse window" />
                            </div>
                            <button className="primary small" disabled={cbPending}>
                              {cbPending ? "Recording…" : "Confirm charge-back"}
                            </button>
                            <button type="button" className="btn small" onClick={() => setActiveActionRow(null)}>
                              Cancel
                            </button>
                          </form>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
      </div>
    </div>
  );
}
