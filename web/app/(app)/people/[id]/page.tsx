import Link from "next/link";
import { notFound } from "next/navigation";
import { db, has } from "@/lib/auth";
import { href } from "@/lib/filters";
import { money, moneyExact, date, signClass } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { addLedgerEntry, createPersonTelegramCode, unlinkPersonTelegram } from "../actions";
import { DocsPanel } from "@/components/DocsPanel";
import { DotFileCard } from "@/components/DotFileCard";
import { Timeline } from "@/components/Timeline";
import { TelegramPairCard, type TelegramLinkRow } from "@/components/TelegramPairCard";

export default async function PersonPage(props: PageProps<"/people/[id]">) {
  const { id } = await props.params;
  if (!/^\d{1,15}$/.test(id)) notFound();
  const sp = await props.searchParams;
  const tab = typeof sp.tab === "string" ? sp.tab : "overview";
  const d = await db(async (q, u) => {
    const [p] = await q<{ id: number; full_name: string; aliases: string[]; role: string; short_name: string; phone: string | null; email: string | null; hire_date: string; end_date: string | null; active: boolean; notes: string | null;
      status: string; license_number: string | null; license_state: string | null; license_class: string | null; license_expires: string | null; medical_card_expires: string | null; address: string | null; emergency_contact: string | null; lic_soon: boolean; med_soon: boolean }>(
      `select p.*, e.short_name, p.license_expires < current_date + 30 lic_soon, p.medical_card_expires < current_date + 30 med_soon
         from people p join entities e on e.id = p.entity_id where p.id = $1`, [id]);
    if (!p) return null;
    const money_ok = has(u, "settlements.view");
    return {
      u, p, money_ok,
      assignments: await q<{ id: number; truck_id: number; unit_no: string; seat: string; tier: string; start_date: string; end_date: string | null }>(
        `select a.id, t.id truck_id, t.unit_no, a.seat,
                case pt.basis when 'percent' then pt.label || ' ' || pt.percent || '%'
                              when 'per_load' then pt.label || ' $' || round(pt.rate_cents / 100.0, 2) || '/load'
                              else pt.label || ' ' || round(pt.rate_cents, 2) || '¢/mi' end tier,
                a.start_date, a.end_date from truck_assignments a
           join trucks t on t.id = a.truck_id join pay_tiers pt on pt.id = a.pay_tier_id where a.person_id = $1 order by a.start_date desc`, [id]),
      overrides: await q<{ id: number; basis: string; percent: number | null; rate_cents: number | null; start_date: string; end_date: string | null; reason: string }>(
        "select id, basis, percent::float8, rate_cents::float8, start_date, end_date, reason from person_pay_overrides where person_id = $1 order by start_date desc", [id]),
      settlements: money_ok ? await q<{ id: number; period_start: string; period_end: string; gross_cents: number; pay_cents: number; deductions_cents: number; net_cents: number; status: string }>(
        "select id, period_start, period_end, gross_cents, pay_cents, deductions_cents, net_cents, status from settlements where person_id = $1 order by period_end desc limit 52", [id]) : [],
      ledger: money_ok ? await q<{ id: number; ts: string; type: string; amount_cents: number; note: string | null; balance_cents: number; settlement_id: number | null }>(
        "select id, ts, type, amount_cents, note, balance_cents, settlement_id from person_ledger_running where person_id = $1 order by ts desc, id desc", [id]) : [],
      cards: await q<{ id: number; provider: string; last4: string; status: string }>("select id, provider, last4, status from fuel_cards where person_id = $1", [id]),
      alerts: has(u, "alerts.view") ? await q<{ id: number; rule_code: string; severity: string; title: string; status: string }>(
        "select id, rule_code, severity, title, status from alerts where person_id = $1 order by created_at desc limit 30", [id]) : [],
      telegramLinks: await q<{ id: number; username: string | null; first_name: string | null; language: string; linked_at: Date; last_seen_at: Date | null }>(
        "select id, username, first_name, language, linked_at, last_seen_at from telegram_links where person_id = $1 and active order by linked_at desc",
        [id],
      ),
    };
  }, "drivers.view");
  if (!d) notFound();
  const { p } = d;
  const tgLinks: TelegramLinkRow[] = d.telegramLinks.map((l) => ({
    ...l,
    linked_at: l.linked_at.toISOString(),
    last_seen_at: l.last_seen_at ? l.last_seen_at.toISOString() : null,
  }));
  const balance = d.ledger[0]?.balance_cents ?? 0;
  const tabs: [string, string][] = [["overview", "Overview"], ["timeline", "Timeline"], ...(d.money_ok ? [["settlements", `Settlements (${d.settlements.length})`], ["ledger", "Ledger"]] as [string, string][] : []), ["dot", "DOT file"], ["docs", "Documents"], ["alerts", `Alerts (${d.alerts.length})`]];
  const today = new Date().toISOString().slice(0, 10);
  return (
    <>
      <PageHeader title={p.full_name} showFilters={false}>
        {has(d.u, "drivers.edit") && <>
          <Link className="btn" href={`/admin/assignments/new?person_id=${p.id}`}>Assign to truck</Link>
          <Link className="btn" href={`/admin/pay-overrides/new?person_id=${p.id}`}>Pay override</Link>
          <Link className="btn" href={`/admin/people/${p.id}`}>Edit</Link>
        </>}
      </PageHeader>
      <p className="muted" style={{ marginTop: -8 }}>
        {p.role === "owner" ? "Owner-operator" : "Company driver"} · {p.short_name} · since {date(p.hire_date)}{p.end_date ? ` until ${date(p.end_date)}` : ""}
        {p.aliases.length > 0 && <> · also written as {p.aliases.join(", ")}</>}
        {d.money_ok && balance !== 0 && <> · ledger: <span className={balance > 0 ? "neg" : "pos"}>{balance > 0 ? `owes ${money(balance)}` : `company owes ${money(-balance)}`}</span></>}
      </p>
      <nav className="tabs">{tabs.map(([k, l]) => <Link key={k} href={href(`/people/${p.id}`, sp, { tab: k })} className={tab === k ? "on" : ""}>{l}</Link>)}</nav>

      {tab === "overview" && (
        <div className="grid g2">
          <div className="panel">
            <h2>Profile</h2>
            <dl className="kv mt">
              <dt>Status</dt><dd><span className={`badge ${p.status === "active" ? "ok" : "warn"}`}>{p.status.replace("_", " ")}</span></dd>
              <dt>Phone</dt><dd>{p.phone ?? "—"}</dd><dt>Email</dt><dd>{p.email ?? "—"}</dd>
              <dt>CDL</dt><dd>{p.license_number ? `${p.license_number} ${p.license_state ?? ""} ${p.license_class ? `class ${p.license_class}` : ""}` : "—"}</dd>
              <dt>CDL expires</dt><dd className={p.lic_soon ? "neg" : ""}>{date(p.license_expires)}</dd>
              <dt>Medical card</dt><dd className={p.med_soon ? "neg" : ""}>{date(p.medical_card_expires)}</dd>
              <dt>Address</dt><dd>{p.address ?? "—"}</dd><dt>Emergency</dt><dd>{p.emergency_contact ?? "—"}</dd>
            </dl>
          </div>
          <div className="panel">
            <h2>Truck history</h2>
            {d.assignments.length === 0 ? <p className="muted">Not assigned to a truck.</p> : (
              <table className="mt"><tbody>{d.assignments.map((a) => (
                <tr key={a.id}><td><Link href={`/trucks/${a.truck_id}`}>{a.unit_no}</Link></td><td className="muted">{a.seat}</td><td className="muted small">{a.tier}</td>
                  <td className="small">{date(a.start_date)} → {a.end_date ? date(a.end_date) : <span className="pos">now</span>}</td></tr>))}</tbody></table>
            )}
          </div>
          <div className="panel">
            <h2>Pay overrides</h2>
            {d.overrides.length === 0 ? <p className="muted">Standard tier.</p> : (
              <table className="mt"><tbody>{d.overrides.map((o) => (
                <tr key={o.id}>
                  <td>{o.basis === "percent" ? `${o.percent}%` : o.basis === "per_load" ? `${moneyExact(o.rate_cents ?? 0)}/load` : `${o.rate_cents ?? 0}¢/mi`}</td>
                  <td className="small">{date(o.start_date)} → {o.end_date ? date(o.end_date) : "now"}</td>
                  <td className="muted small">{o.reason}</td>
                </tr>
              ))}</tbody></table>
            )}
            <h2 className="mt">Fuel cards</h2>
            {d.cards.length === 0 ? <p className="muted">None in their name.</p> : <p>{d.cards.map((c) => `${c.provider} ····${c.last4} (${c.status})`).join(", ")}</p>}
            {p.notes && <><h2 className="mt">Notes</h2><p className="muted">{p.notes}</p></>}
          </div>
          <TelegramPairCard
            links={tgLinks}
            personId={p.id}
            canManage={has(d.u, "drivers.edit", "employees.edit")}
            createOfficeCode={createPersonTelegramCode}
            unlinkOffice={unlinkPersonTelegram}
          />
        </div>
      )}

      {tab === "settlements" && (
        <div className="panel table-wrap">
          {d.settlements.length === 0 ? <p className="muted">No settlements yet.</p> : (
            <table><thead><tr><th>Period</th><th className="num">Gross</th><th className="num">Pay</th><th className="num">Deductions</th><th className="num">Net</th><th>Status</th></tr></thead>
              <tbody>{d.settlements.map((s) => (
                <tr key={s.id}><td><Link href={`/settlements/${s.id}`}>{date(s.period_start)} – {date(s.period_end)}</Link></td><td className="num">{moneyExact(s.gross_cents)}</td>
                  <td className="num">{moneyExact(s.pay_cents)}</td><td className="num">{moneyExact(s.deductions_cents)}</td><td className="num"><b>{moneyExact(s.net_cents)}</b></td><td><span className="badge">{s.status}</span></td></tr>))}</tbody></table>
          )}
        </div>
      )}

      {tab === "ledger" && (
        <div className="grid g-wide">
          <div className="panel table-wrap">
            <div className="panel-head"><h2>Ledger</h2><span className="muted small">+ person owes the company · − company owes the person</span></div>
            {d.ledger.length === 0 ? <p className="muted">No deposits, advances or repayments recorded.</p> : (
              <table><thead><tr><th>Date</th><th>Type</th><th>Note</th><th className="num">Amount</th><th className="num">Balance</th></tr></thead>
                <tbody>{d.ledger.map((l) => (
                  <tr key={l.id}><td>{date(l.ts)}</td><td>{l.type}</td><td className="muted">{l.note}{l.settlement_id && <> · <Link href={`/settlements/${l.settlement_id}`}>settlement</Link></>}</td>
                    <td className={`num ${signClass(-l.amount_cents)}`}>{l.amount_cents > 0 ? "+" : ""}{moneyExact(l.amount_cents)}</td><td className="num"><b>{moneyExact(l.balance_cents)}</b></td></tr>))}</tbody></table>
            )}
          </div>
          {has(d.u, "settlements.edit") && (
            <div className="panel">
              <h2>Add ledger entry</h2>
              {sp.error && <div className="error mt">{String(sp.error)}</div>}
              {sp.saved && <div className="success mt">Saved.</div>}
              <form action={addLedgerEntry.bind(null, p.id)} className="stack mt">
                <div className="field"><label>Type</label><select name="type">
                  <option value="advance">Advance (person owes it back)</option>
                  <option value="deposit">Deposit owed by person</option>
                  <option value="repayment">Repayment (reduces what they owe)</option>
                  <option value="adjustment">Adjustment</option>
                </select></div>
                <div className="field"><label>For adjustments</label><select name="direction"><option value="person_owes">Person owes company</option><option value="company_owes">Company owes person</option></select></div>
                <div className="field"><label>Date</label><input type="date" name="ts" defaultValue={today} required /></div>
                <div className="field"><label>Amount ($)</label><input name="amount" inputMode="decimal" placeholder="500.00" required /></div>
                <div className="field"><label>Note</label><input name="note" placeholder="e.g. truck deposit, paper note from Nov 3" /></div>
                <button className="primary">Add entry</button>
              </form>
            </div>
          )}
        </div>
      )}

      {tab === "timeline" && <Timeline subject="person" id={p.id} path={`/people/${p.id}`} sp={sp} />}
      {tab === "dot" && <DotFileCard subject="driver" id={p.id} />}
      {tab === "docs" && <DocsPanel link={{ person_id: p.id }} category="driver" title="Driver documents" hint="CDL, medical card, agreements, training" />}

      {tab === "alerts" && (
        <div className="panel">{d.alerts.length === 0 ? <p className="muted">No alerts.</p> : (
          <table><tbody>{d.alerts.map((a) => <tr key={a.id}><td><span className={`badge ${a.severity}`}>{a.rule_code}</span></td><td><Link href={`/alerts/${a.id}`}>{a.title}</Link></td><td><span className="badge">{a.status}</span></td></tr>)}</tbody></table>
        )}</div>
      )}
    </>
  );
}
