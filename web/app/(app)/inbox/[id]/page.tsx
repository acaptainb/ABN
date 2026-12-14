import Link from "next/link";
import { Fragment } from "react";
import { notFound } from "next/navigation";
import { db, has } from "@/lib/auth";
import { dateTime, moneyExact } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { LoadForm, type StopIn } from "../../dispatch/LoadForm";
import { loadFormOptions } from "../../dispatch/options";
import { saveLoad } from "../../dispatch/actions";
import { approveDetentionCharge, approveDocument, approveInvoiceDraft, approvePayment, createCustomerFromItem, dismissItem, rejectItem } from "../actions";
import { RevisionPanel, type RevisionDiffRow } from "./RevisionPanel";

type Extracted = {
  doc_kind: string; summary: string; broker: { name: string | null; mc: string | null; email: string | null; phone: string | null };
  load_number: string | null; reference_numbers: string | null; rate_total: number | null; line_items: { description: string; amount: number }[];
  equipment: string | null; commodity: string | null; weight_lbs: number | null; loaded_miles: number | null;
  reefer?: { temp_f?: number | null; mode?: string | null; precool_required?: boolean | null } | null;
  seal_number?: string | null;
  lumper?: { amount?: number | null; receipt_number?: string | null; paid_by?: string | null } | null;
  pod?: { signed?: boolean | null; signed_by?: string | null; signed_on?: string | null; pieces_received?: number | null; problems?: string | null } | null;
  stops: { kind: string; facility: string | null; address: string | null; city: string | null; state: string | null; zip: string | null; appt_start: string | null; appt_end: string | null; notes: string | null }[];
  payments: { invoice_number: string | null; load_number: string | null; amount: number; paid_on: string | null }[];
  evidence: { field: string; quote: string }[]; uncertain: string[];
};

type FmcsaCheck = {
  status?: string | null;
  mc?: string | null;
  legal_name?: string | null;
  reason?: string | null;
  level?: "ok" | "amber" | "red";
  domain_match?: boolean | null;
  authority_age_days?: number | null;
};

export default async function InboxItem(props: PageProps<"/inbox/[id]">) {
  const { id: raw } = await props.params;
  if (!/^\d{1,15}$/.test(raw)) notFound();
  const id = Number(raw);
  const sp = await props.searchParams;
  const d = await db(async (q, u) => {
    const [it] = await q<{ id: number; kind: string; doc_kind: string | null; title: string; status: string; extracted: Extracted; checks: { name: string; ok: boolean; detail: string }[];
      suggestions: {
        customer_id?: number; load_id?: number; existing_load_id?: number; expires_on?: string;
        customer?: string; load_number?: string; payment_terms_days?: number; linehaul_description?: string;
        rate_cents?: number; total_cents?: number; expenses?: { description: string; amount_cents: number }[];
        place?: string; dwell_hours?: number; free_hours?: number; billable_hours?: number; rate_cents_per_hour?: number;
        suggested_cents?: number; description?: string;
        stops_central?: { appt_start?: string | null; appt_end?: string | null }[];
        payments?: { invoice_id: number | null; invoice_number: string | null; amount_cents: number; balance_cents: number | null }[];
      };
      document_id: number | null; email_id: number | null; provider: string | null; model: string | null; created_at: Date; result_load_id: number | null; result_note: string | null;
      proposal_type: string | null; diff_json: RevisionDiffRow[] | null; fmcsa_check: FmcsaCheck | null; ocr_engine: string | null; blur_score: number | null;
      from_addr: string | null; from_name: string | null; subject: string | null; body_text: string | null; mime: string | null }>(
      `select i.id, i.kind, i.doc_kind, i.title, i.status, i.extracted, i.checks, i.suggestions,
              i.document_id, i.email_id, i.provider, i.model, i.created_at, i.result_load_id, i.result_note,
              i.proposal_type, i.diff_json, i.fmcsa_check, i.ocr_engine, i.blur_score::float8,
              e.from_addr, e.from_name, e.subject, left(e.body_text, 4000) body_text, doc.mime
         from ai_inbox i left join email_messages e on e.id = i.email_id left join documents doc on doc.id = i.document_id where i.id = $1`, [id]);
    if (!it) return null;
    return {
      u, it,
      opts: it.kind === "load_draft" && it.status === "new" ? await loadFormOptions(q) : null,
      loads: it.kind === "document" ? await q<{ id: number; label: string }>(
        "select id, coalesce(load_number, trip_id) || ' · ' || coalesce(origin_city,'') || ' → ' || coalesce(dest_city,'') || ' · ' || to_char(pu_date, 'Mon DD') label from loads order by pu_date desc limit 300") : [],
      customers: it.kind === "payment" ? await q<{ id: number; name: string }>("select id, name from customers where active order by name") : [],
    };
  }, "dispatch.view", "finance.view");
  if (!d) notFound();
  const { it } = d;
  const x = it.extracted;
  const failed = it.checks.filter((c) => !c.ok);
  const canAct = it.status === "new" && has(d.u, "dispatch.edit", "finance.edit");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  const defaultDueDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(
    // eslint-disable-next-line react-hooks/purity
    new Date(Date.now() + (it.suggestions.payment_terms_days ?? 30) * 86_400_000),
  );
  const stops: StopIn[] = (x.stops ?? []).map((s, idx) => {
    const central = it.suggestions.stops_central?.[idx];
    return {
      kind: s.kind, facility: s.facility ?? "", address: s.address ?? "", city: s.city ?? "", state: (s.state ?? "").toUpperCase().slice(0, 2),
      zip: s.zip ?? "", appt_start: (central?.appt_start ?? s.appt_start)?.slice(0, 16) ?? "", appt_end: (central?.appt_end ?? s.appt_end)?.slice(0, 16) ?? "", notes: s.notes ?? "",
    };
  });
  const fmcsaTone = it.fmcsa_check?.level === "ok" ? "ok" : it.fmcsa_check?.level === "amber" ? "med" : it.fmcsa_check?.level === "red" ? "high"
    : it.fmcsa_check?.status === "active" && it.fmcsa_check.domain_match !== false ? "ok" : it.fmcsa_check?.status === "active" ? "med" : "high";

  return (
    <>
      <PageHeader title={it.title} showFilters={false}>
        <span className="badge">{it.status}</span>
        {it.proposal_type === "load_revision" && <span className="badge med">Rate con revision</span>}
        {it.proposal_type === "invoice_draft" && <span className="badge ok">Draft invoice</span>}
        {it.proposal_type === "detention_charge" && <span className="badge med">Detention claim</span>}
        {it.fmcsa_check && (
          <span className={`badge ${fmcsaTone}`}>
            FMCSA: {it.fmcsa_check.status ?? it.fmcsa_check.level ?? "checked"}
          </span>
        )}
      </PageHeader>
      <p className="muted small" style={{ marginTop: -8 }}>
        <Link href="/inbox">AI inbox</Link> / read by {it.provider === "ollama" ? "local model" : it.provider === "fixture" ? "saved demo answer" : it.provider} ({it.model}) · {dateTime(it.created_at)}
        {it.ocr_engine ? ` · OCR: ${it.ocr_engine}` : ""}
        {it.blur_score != null ? (
          <span className={it.blur_score < 60 ? " text-amber-400" : ""}>
            {` · blur ${it.blur_score.toFixed(0)}${it.blur_score < 60 ? " (hard to read)" : ""}`}
          </span>
        ) : null}
        {it.result_note ? ` · ${it.result_note}` : ""}
      </p>
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}

      <div className="grid g2">
        <div className="stack">
          <div className="panel">
            <h2>Checks</h2>
            <p className="small muted">Done by code, not AI. Anything not passed needs a look before approving.</p>
            <table><tbody>{it.checks.map((c, k) => (
              <tr key={k}><td style={{ width: 24 }}>{c.ok ? <span className="badge ok">✓</span> : <span className="badge warn">!</span>}</td><td>{c.name}</td><td className="small muted">{c.detail}</td></tr>))}</tbody></table>
            {x.uncertain?.length > 0 && <div className="notice small mt"><b>The AI wasn&apos;t sure about:</b> {x.uncertain.join("; ")}</div>}
          </div>
          {it.document_id && (
            <div className="panel" style={{ padding: 8 }}>
              <div className="panel-head" style={{ padding: "6px 8px 0" }}><h2>Document</h2><a className="small" href={`/api/documents/${it.document_id}`} target="_blank" rel="noreferrer">Open full size</a></div>
              {it.mime?.startsWith("image/")
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={`/api/documents/${it.document_id}`} alt="Document" style={{ width: "100%", borderRadius: 8 }} />
                : <iframe src={`/api/documents/${it.document_id}`} title="Document" style={{ width: "100%", height: 560, border: 0, borderRadius: 8, background: "#fff" }} />}
            </div>
          )}
          {it.email_id && (
            <div className="panel">
              <h2>Email</h2>
              <div className="small muted mt">From {it.from_name} &lt;{it.from_addr}&gt; · {it.subject}</div>
              <pre style={{ whiteSpace: "pre-wrap", fontFamily: "var(--font-body)", fontSize: 13, color: "var(--muted)", maxHeight: 300, overflow: "auto" }}>{it.body_text}</pre>
            </div>
          )}
          <div className="panel">
            <h2>Quotes the AI used</h2>
            <table className="mt"><tbody>{(x.evidence ?? []).map((e, k) => <tr key={k}><td className="small muted">{e.field}</td><td className="mono">“{e.quote}”</td></tr>)}</tbody></table>
          </div>
        </div>

        <div className="stack">
          {it.kind === "load_draft" && (
            <>
              {it.proposal_type === "load_revision" && Array.isArray(it.diff_json) && it.diff_json.length > 0 && (
                <RevisionPanel
                  inboxId={id}
                  existingLoadId={it.suggestions.existing_load_id}
                  diffs={it.diff_json}
                  canAct={canAct}
                />
              )}
              {it.fmcsa_check && (
                <div className="panel">
                  <div className="panel-head">
                    <h2>FMCSA Broker Verification</h2>
                    <span className={`badge ${fmcsaTone}`}>{it.fmcsa_check.status ?? it.fmcsa_check.level ?? "unknown"}</span>
                  </div>
                  <dl className="kv small">
                    {it.fmcsa_check.legal_name && <><dt>Legal name</dt><dd>{it.fmcsa_check.legal_name}</dd></>}
                    {it.fmcsa_check.mc && <><dt>MC</dt><dd className="mono">{it.fmcsa_check.mc}</dd></>}
                    {it.fmcsa_check.authority_age_days != null && <><dt>Authority age</dt><dd className="mono">{it.fmcsa_check.authority_age_days} days</dd></>}
                    {it.fmcsa_check.domain_match != null && <><dt>Email domain</dt><dd>{it.fmcsa_check.domain_match ? <span className="pos">verified match</span> : <span className="neg">mismatch</span>}</dd></>}
                    {it.fmcsa_check.reason && <><dt>Note</dt><dd>{it.fmcsa_check.reason}</dd></>}
                  </dl>
                </div>
              )}
              <div className="panel">
                <h2>Proposed load</h2>
                <dl className="kv mt">
                  <dt>Broker</dt><dd>{x.broker?.name ?? "—"} {x.broker?.mc && <span className="faint">{/^mc/i.test(x.broker.mc) ? x.broker.mc : `MC ${x.broker.mc}`}</span>}</dd>
                  <dt>Load #</dt><dd>{x.load_number ?? "—"}</dd><dt>Rate</dt><dd>{x.rate_total != null ? moneyExact(Math.round(x.rate_total * 100)) : "—"}</dd>
                  {x.reefer && (x.reefer.temp_f != null || x.reefer.mode) && (
                    <><dt>Reefer</dt><dd className="mono">{[x.reefer.temp_f != null ? `${x.reefer.temp_f}°F` : null, x.reefer.mode, x.reefer.precool_required ? "precool" : null].filter(Boolean).join(" · ")}</dd></>
                  )}
                  {x.seal_number && <><dt>Seal #</dt><dd className="mono">{x.seal_number}</dd></>}
                  {(x.line_items ?? []).map((li, k) => <Fragment key={k}><dt className="faint">  {li.description}</dt><dd>{moneyExact(Math.round(li.amount * 100))}</dd></Fragment>)}
                </dl>
                {it.suggestions.existing_load_id && it.proposal_type !== "load_revision" && (
                  <p className="error small mt">This load number already exists: <Link href={`/dispatch/loads/${it.suggestions.existing_load_id}`}>open it</Link>. It may be a duplicate or an updated rate con.</p>
                )}
                {canAct && !it.suggestions.customer_id && x.broker?.name && (
                  <form action={createCustomerFromItem.bind(null, id)} className="mt"><button className="small">Add “{x.broker.name}” as a customer</button></form>
                )}
              </div>
              {it.proposal_type === "load_revision" ? (
                it.result_load_id ? <Link className="btn" href={`/dispatch/loads/${it.result_load_id}`}>Open the updated load</Link> : null
              ) : canAct && d.opts ? (
                <div>
                  <p className="small muted">Check and correct anything below, then create the load. The document is attached to it automatically.</p>
                  <LoadForm key={`customer-${it.suggestions.customer_id ?? "none"}`} action={saveLoad.bind(null, null)} submit="Approve — create load" {...d.opts}
                    hidden={{ inbox_id: String(id), document_id: it.document_id ? String(it.document_id) : "" }}
                    initial={{
                      load_number: x.load_number ?? "", customer_id: it.suggestions.customer_id ?? null, entity_id: d.opts.entities.length === 1 ? d.opts.entities[0].id : null,
                      truck_id: null, person_id: null, rate: x.rate_total != null ? x.rate_total.toFixed(2) : "",
                      rate_con: x.rate_total != null ? x.rate_total.toFixed(2) : "",
                      equipment: x.equipment ?? "",
                      weight_lbs: x.weight_lbs?.toString() ?? "", commodity: x.commodity ?? "", instructions: "",
                      reference_numbers: x.reference_numbers ?? "", loaded_miles: x.loaded_miles?.toString() ?? "",
                      reefer_temp_f: x.reefer?.temp_f != null ? String(x.reefer.temp_f) : "",
                      reefer_mode: x.reefer?.mode ?? "",
                      precool_required: Boolean(x.reefer?.precool_required),
                      seal_number: x.seal_number ?? "",
                      stops,
                    }} />
                </div>
              ) : it.result_load_id ? <Link className="btn" href={`/dispatch/loads/${it.result_load_id}`}>Open the created load</Link> : null}
            </>
          )}

          {it.kind === "document" && (
            <div className="panel">
              <h2>Attach to a load</h2>
              <p className="small muted">{x.summary}</p>
              {(x.lumper?.amount != null || x.pod?.signed != null || x.seal_number || it.suggestions.expires_on) && (
                <dl className="kv small mt">
                  {it.suggestions.expires_on && <><dt>Expires on</dt><dd className="mono">{it.suggestions.expires_on}</dd></>}
                  {x.lumper?.amount != null && <><dt>Lumper</dt><dd className="mono">${x.lumper.amount.toFixed(2)}{x.lumper.receipt_number ? ` · #${x.lumper.receipt_number}` : ""}{x.lumper.paid_by ? ` (${x.lumper.paid_by})` : ""}</dd></>}
                  {x.pod?.signed != null && <><dt>POD</dt><dd>{x.pod.signed ? "Signed" : "Unsigned"}{x.pod.signed_by ? ` by ${x.pod.signed_by}` : ""}{x.pod.problems ? <span className="neg"> · {x.pod.problems}</span> : null}</dd></>}
                  {x.seal_number && <><dt>Seal #</dt><dd className="mono">{x.seal_number}</dd></>}
                </dl>
              )}
              {canAct && (
                <form action={approveDocument.bind(null, id)} className="stack mt">
                  <select name="load_id" defaultValue={it.suggestions.load_id ?? ""} aria-label="Load" required>
                    <option value="" disabled>Choose load…</option>{d.loads.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                  </select>
                  {x.doc_kind === "pod" && <label className="check small"><input type="checkbox" name="mark_delivered" defaultChecked /> Mark the load delivered</label>}
                  <button className="primary">Approve — attach</button>
                </form>
              )}
            </div>
          )}

          {it.kind === "payment" && (
            <div className="panel">
              <h2>Payment</h2>
              <table className="mt"><tbody>{(it.suggestions.payments ?? []).map((p, k) => (
                <tr key={k}><td>{p.invoice_number ? <Link href={`/finance/invoices/${p.invoice_id}`}>{p.invoice_number}</Link> : <span className="neg">no matching invoice</span>}</td>
                  <td className="num">{moneyExact(p.amount_cents)}</td><td className="small muted num">{p.balance_cents != null ? `balance ${moneyExact(p.balance_cents)}` : ""}</td></tr>))}</tbody></table>
              {canAct && (
                <form action={approvePayment.bind(null, id)} className="stack mt">
                  <select name="customer_id" defaultValue={it.suggestions.customer_id ?? ""} aria-label="Customer" required><option value="" disabled>Customer…</option>{d.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                  <div className="row"><input type="date" name="received_on" defaultValue={x.payments?.[0]?.paid_on ?? today} aria-label="Received on" /><input name="method" placeholder="ACH / check" aria-label="Method" /><input name="reference" placeholder="Reference" aria-label="Reference" /></div>
                  <button className="primary">Approve — record payment</button>
                </form>
              )}
            </div>
          )}

          {it.kind === "proposal" && it.proposal_type === "invoice_draft" && (
            <div className="panel">
              <h2>Proposed draft invoice</h2>
              <p className="small muted">{x.summary}</p>
              <dl className="kv small mt">
                <dt>Customer</dt><dd>{it.suggestions.customer ?? "—"}</dd>
                <dt>Load</dt><dd>{it.suggestions.load_id ? <Link href={`/dispatch/loads/${it.suggestions.load_id}`}>{it.suggestions.load_number ?? `#${it.suggestions.load_id}`}</Link> : "—"}</dd>
                <dt>Linehaul</dt><dd className="mono">{moneyExact(it.suggestions.rate_cents ?? 0)}</dd>
                {(it.suggestions.expenses ?? []).map((e, k) => (
                  <Fragment key={k}><dt className="faint">{e.description}</dt><dd className="mono">{moneyExact(e.amount_cents)}</dd></Fragment>
                ))}
                <dt>Total</dt><dd className="mono"><b>{moneyExact(it.suggestions.total_cents ?? 0)}</b></dd>
              </dl>
              {canAct && (
                <form action={approveInvoiceDraft.bind(null, id)} className="stack mt">
                  <div className="field">
                    <label>Due date</label>
                    <input
                      type="date"
                      name="due_date"
                      defaultValue={defaultDueDate}
                      required
                    />
                  </div>
                  <div className="field">
                    <label>Invoice note (optional)</label>
                    <input name="notes" placeholder="Thank you for your business" />
                  </div>
                  <button className="primary">Approve — create draft invoice</button>
                </form>
              )}
            </div>
          )}

          {it.kind === "proposal" && it.proposal_type === "detention_charge" && (
            <div className="panel">
              <h2>Proposed detention billing</h2>
              <p className="small muted">{x.summary}</p>
              <dl className="kv small mt">
                <dt>Load</dt><dd>{it.suggestions.load_id ? <Link href={`/dispatch/loads/${it.suggestions.load_id}`}>{it.suggestions.load_number ?? `#${it.suggestions.load_id}`}</Link> : "—"}</dd>
                <dt>Stop</dt><dd>{it.suggestions.place ?? "—"}</dd>
                <dt>Dwell</dt><dd className="mono">{it.suggestions.dwell_hours ?? "—"} hrs ({it.suggestions.free_hours ?? 2}h free → {it.suggestions.billable_hours ?? "—"}h billable)</dd>
              </dl>
              {canAct && (
                <form action={approveDetentionCharge.bind(null, id)} className="stack mt">
                  <div className="field">
                    <label>Billable amount ($)</label>
                    <input
                      name="amount"
                      inputMode="decimal"
                      defaultValue={((it.suggestions.suggested_cents ?? 5000) / 100).toFixed(2)}
                      required
                    />
                  </div>
                  <div className="field">
                    <label>Description</label>
                    <input name="description" defaultValue={it.suggestions.description ?? "Detention"} required />
                  </div>
                  <button className="primary">Approve — log billable detention</button>
                </form>
              )}
            </div>
          )}

          {canAct && (
            <div className="panel">
              <div className="row">
                <form action={rejectItem.bind(null, id)} className="row" style={{ flex: 1 }}>
                  <input name="reason" placeholder="Why reject? (wrong document, AI misread…)" aria-label="Reject reason" style={{ flex: 1 }} />
                  <button className="danger small">Reject</button>
                </form>
                <form action={dismissItem.bind(null, id)}><button className="small">Mark handled</button></form>
              </div>
              {failed.length > 0 && <p className="small neg mt">{failed.length} check{failed.length === 1 ? "" : "s"} didn&apos;t pass — compare with the document before approving.</p>}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
