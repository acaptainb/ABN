"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

const SOURCES = [
  { v: "relay", l: "Amazon Relay — trips CSV", needs: "entity" },
  { v: "relay_invoice", l: "Amazon Relay — invoice XLSX/CSV (verifies rates)", needs: "" },
  { v: "loads_manual", l: "Broker / ABN loads — CSV (template)", needs: "entity" },
  { v: "tcs", l: "TCS fuel transactions — CSV/XLSX", needs: "" },
  { v: "mudflap", l: "Mudflap fuel — CSV/XLSX", needs: "" },
  { v: "toll", l: "Tolls (PrePass / Bestpass / E-ZPass / I-PASS) — CSV/XLSX", needs: "" },
  { v: "bank", l: "Bank or credit card statement — CSV", needs: "account" },
  { v: "eld", l: "Panda ELD — IFTA / mileage by state CSV", needs: "" },
];

type Result = {
  error?: string; mode?: string; source?: string; row_count?: number; inserted?: number; duplicates?: number; errors?: number;
  mapping?: Record<string, string | null>; missing?: string[]; preview?: Record<string, unknown>[]; error_rows?: { row: number; error: string }[];
  warnings?: string[]; duplicate_of?: number; resolved?: Record<string, number>; period?: [string, string];
};

export function ImportForm({ accounts, entities }: { accounts: { id: number; label: string }[]; entities: { id: number; short_name: string }[] }) {
  const [source, setSource] = useState("relay");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Result | null>(null);
  const [form, setForm] = useState<FormData | null>(null);
  const router = useRouter();
  const needs = SOURCES.find((s) => s.v === source)?.needs;

  async function send(fd: FormData, mode: "preview" | "commit") {
    setBusy(true);
    fd.set("mode", mode);
    try {
      const r = await fetch("/api/imports", { method: "POST", body: fd });
      const j = await r.json();
      setRes(r.ok ? j : { ...(j.detail ?? {}), error: j.error });
      if (r.ok && mode === "commit") router.refresh();
    } catch (e) {
      setRes({ error: String(e) });
    } finally {
      setBusy(false);
    }
  }

  const cols = res?.preview?.length ? Object.keys(res.preview[0]) : [];
  return (
    <div className="stack mt">
      <form className="form" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); setForm(fd); setRes(null); send(fd, "preview"); }}>
        <div className="field full"><label>Source</label>
          <select name="source" value={source} onChange={(e) => { setSource(e.target.value); setRes(null); }}>{SOURCES.map((s) => <option key={s.v} value={s.v}>{s.l}</option>)}</select>
          {source === "loads_manual" && (
            <span className="hint"><a href="/api/imports?template=loads" download="abn-example-loads.csv">Download example loads CSV</a></span>
          )}
        </div>
        {needs === "account" && (
          <div className="field full"><label>Account this statement belongs to</label>
            <select name="account_id" required defaultValue="">{<option value="" disabled>{accounts.length ? "Choose…" : "Add accounts in Admin → Bank accounts first"}</option>}{accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select>
          </div>
        )}
        {needs === "entity" && (
          <div className="field full"><label>Company</label>
            <select name="entity_id" required defaultValue="">{<option value="" disabled>Choose…</option>}{entities.map((e) => <option key={e.id} value={e.id}>{e.short_name}</option>)}</select>
          </div>
        )}
        <div className="field full"><label>File</label><input type="file" name="file" accept=".csv,.xlsx,.xls,.txt" required /></div>
        <div className="full"><button className="primary" disabled={busy}>{busy ? "Reading…" : "Preview"}</button></div>
      </form>

      {res?.error && <div className="error">{res.error}{res.duplicate_of ? ` (batch #${res.duplicate_of})` : ""}</div>}
      {res && !res.error && res.mode === "commit" && (
        <div className="success">
          Imported: <b>{res.inserted}</b> inserted · {res.duplicates} duplicates skipped · {res.errors} errors.
          {res.resolved && <> Matched {res.resolved.fuel ?? 0} fills, {res.resolved.loads ?? 0} loads, categorized {res.resolved.bank ?? 0} bank rows.</>}
        </div>
      )}
      {res && res.mode === "preview" && (
        <div className="stack">
          <div className="notice">
            {res.row_count} rows read{res.period ? ` · ${res.period[0]} → ${res.period[1]}` : ""} · <b>{res.inserted}</b> new · {res.duplicates} already imported · <span className={res.errors ? "neg" : ""}>{res.errors} with errors</span>
          </div>
          {res.mapping && (
            <div className="small">
              <b>Column mapping</b>
              <div className="row mt" style={{ gap: 6 }}>{Object.entries(res.mapping).map(([k, v]) => <span key={k} className={`badge ${v ? "ok" : res.missing?.includes(k) ? "high" : ""}`}>{k} ← {v ?? "not found"}</span>)}</div>
            </div>
          )}
          {res.warnings?.map((w, i) => <div key={i} className="notice small">{w}</div>)}
          {cols.length > 0 && (
            <div className="table-wrap"><table>
              <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
              <tbody>{res.preview!.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c} className="small">{r[c] == null ? "—" : String(r[c])}</td>)}</tr>)}</tbody>
            </table></div>
          )}
          {!!res.error_rows?.length && (
            <details><summary className="neg small">{res.error_rows.length} rows with errors (won&apos;t be imported)</summary>
              <table className="mt"><tbody>{res.error_rows.slice(0, 200).map((e) => <tr key={e.row}><td className="num">row {e.row}</td><td className="small">{e.error}</td></tr>)}</tbody></table>
            </details>
          )}
          {!res.missing?.length && (res.inserted ?? 0) > 0 && (
            <div className="row"><button className="primary" disabled={busy || !form} onClick={() => form && send(form, "commit")}>{busy ? "Importing…" : `Confirm import of ${res.inserted} rows`}</button><button onClick={() => setRes(null)}>Cancel</button></div>
          )}
        </div>
      )}
    </div>
  );
}
