"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

type Problem = { sheet: string; row: number; message: string };

type TruckRow = { row: number; unit_no: string; company: string; status: string; changes: string[] };
type CardRow = { row: number; provider: string; last4: string; truck: string; status: string; changes: string[] };
type DriverRow = {
  row: number;
  full_name: string;
  company: string;
  truck: string;
  seat: string;
  pay: string;
  status: string;
  changes: string[];
};
type TrailerRow = {
  row: number;
  number: string;
  type: string;
  owned_by: string;
  truck: string;
  status: string;
  changes: string[];
};

type FleetListResult = {
  error?: string;
  mode?: "preview" | "commit";
  saved?: boolean;
  rolled_back?: boolean;
  problems?: Problem[];
  warnings?: string[];
  trucks?: TruckRow[];
  cards?: CardRow[];
  drivers?: DriverRow[];
  trailers?: TrailerRow[];
  summary?: {
    trucks: number;
    trucks_new: number;
    trucks_changed: number;
    trucks_same: number;
    cards: number;
    cards_new: number;
    cards_changed: number;
    cards_same: number;
    drivers: number;
    drivers_new: number;
    drivers_changed: number;
    drivers_same: number;
    trailers: number;
    trailers_new: number;
    trailers_changed: number;
    trailers_same: number;
    problems: number;
    warnings: number;
  };
};

function StatusCell({ status, changes }: { status: string; changes: string[] }) {
  if (status === "new") return <span className="badge ok">new</span>;
  if (status === "same") return <span className="badge">same</span>;
  if (status === "error") return <span className="badge high">problem</span>;
  return (
    <div className="row" style={{ gap: 6 }}>
      <span className="badge info">changed</span>
      <span className="small muted">{changes.join(" · ")}</span>
    </div>
  );
}

export function FleetListForm({ companies }: { companies: string[] }) {
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [res, setRes] = useState<FleetListResult | null>(null);
  const router = useRouter();

  async function send(mode: "preview" | "commit") {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setRes({ error: "File is larger than 10 MB." });
      return;
    }
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      setRes({ error: "Only .xlsx Excel files are supported." });
      return;
    }
    setBusy(true);
    const fd = new FormData();
    fd.set("source", "fleet_list");
    fd.set("mode", mode);
    fd.set("file", file);
    try {
      const r = await fetch("/api/imports", { method: "POST", body: fd });
      const j = (await r.json()) as FleetListResult & { detail?: FleetListResult };
      setRes(r.ok ? j : { ...(j.detail ?? {}), error: j.error });
      if (r.ok && mode === "commit") router.refresh();
    } catch (e) {
      setRes({ error: String(e) });
    } finally {
      setBusy(false);
    }
  }

  const s = res?.summary;
  const problems = res?.problems ?? [];
  const warnings = res?.warnings ?? [];
  const totalRows = (s?.trucks ?? 0) + (s?.drivers ?? 0) + (s?.trailers ?? 0);
  const canConfirm = res?.mode === "preview" && !res.error && problems.length === 0 && totalRows > 0;

  return (
    <div className="stack">
      <div className="grid g-wide">
        <div className="panel">
          <h2>Upload fleet file</h2>
          <p className="muted small mt">
            Preview checks every row against ABN without saving anything. If there are no problems, click Confirm to save everything at once.
          </p>
          <form
            className="stack mt"
            onSubmit={(e) => {
              e.preventDefault();
              setRes(null);
              send("preview");
            }}
          >
            <div className="field">
              <label htmlFor="fleet-file">Excel workbook (.xlsx)</label>
              <input
                id="fleet-file"
                type="file"
                name="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                required
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  setRes(null);
                }}
              />
              <span className="hint">.xlsx only · max 10 MB · blank cells never erase existing info</span>
            </div>
            <div className="row">
              <button type="submit" className="primary" disabled={busy || !file}>
                {busy ? "Checking…" : "Preview"}
              </button>
              {canConfirm && (
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => send("commit")}
                >
                  {busy ? "Saving…" : "Confirm"}
                </button>
              )}
              {res && (
                <button type="button" disabled={busy} onClick={() => setRes(null)}>
                  Clear
                </button>
              )}
            </div>
          </form>
        </div>

        <div className="panel">
          <h2>How it works</h2>
          <ol className="muted small mt" style={{ paddingLeft: 18, lineHeight: 1.6 }}>
            <li>Click <b>Download empty sheet</b> above.</li>
            <li>Fill in the <b>Trucks</b>, <b>Drivers</b> and <b>Trailers</b> tabs (dates like 03/15/2026).</li>
            <li>Upload it here for a preview. Fix any problems shown, then click <b>Confirm</b>.</li>
          </ol>
          {companies.length > 0 && (
            <p className="small faint mt" style={{ marginBottom: 0 }}>
              Companies in ABN: {companies.join(", ")}.
            </p>
          )}
        </div>
      </div>

      {res?.error && <div className="error">{res.error}</div>}

      {res?.saved && s && (
        <div className="success">
          <b>Saved!</b> {s.trucks_new} new / {s.trucks_changed} updated trucks · {s.drivers_new} new / {s.drivers_changed} updated drivers · {s.trailers_new} new / {s.trailers_changed} updated trailers · {s.cards_new} new / {s.cards_changed} updated cards.{" "}
          <Link href="/trucks">View trucks</Link> · <Link href="/people">View drivers</Link> · <Link href="/admin/trailers">View trailers</Link>
        </div>
      )}

      {problems.length > 0 && (
        <div className="panel" style={{ borderColor: "rgba(244, 63, 94, 0.4)" }}>
          <div className="panel-head">
            <h2 className="neg">Problems to fix ({problems.length})</h2>
            <span className="small muted">Confirm is blocked until these are fixed</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Sheet</th>
                  <th className="num">Row</th>
                  <th>Problem</th>
                </tr>
              </thead>
              <tbody>
                {problems.map((p, i) => (
                  <tr key={i}>
                    <td><b>{p.sheet}</b></td>
                    <td className="num">{p.row}</td>
                    <td className="small">{p.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="panel" style={{ borderColor: "rgba(245, 158, 11, 0.4)" }}>
          <div className="panel-head">
            <h2>Warnings ({warnings.length})</h2>
            <span className="small muted">Expired papers won&apos;t block saving</span>
          </div>
          <ul className="small muted" style={{ paddingLeft: 18, margin: 0 }}>
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {s && res?.mode === "preview" && !res.error && (
        <div className="notice">
          Preview only (nothing saved yet): <b>{s.trucks}</b> trucks ({s.trucks_new} new, {s.trucks_changed} changed, {s.trucks_same} same) ·{" "}
          <b>{s.drivers}</b> drivers ({s.drivers_new} new, {s.drivers_changed} changed, {s.drivers_same} same) ·{" "}
          <b>{s.trailers}</b> trailers ({s.trailers_new} new, {s.trailers_changed} changed, {s.trailers_same} same) ·{" "}
          <b>{s.cards}</b> fuel cards ({s.cards_new} new, {s.cards_changed} changed, {s.cards_same} same).
        </div>
      )}

      {(res?.trucks?.length ?? 0) > 0 && (
        <div className="panel">
          <div className="panel-head">
            <h2>Trucks ({res!.trucks!.length})</h2>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="num">Row</th>
                  <th>Truck</th>
                  <th>Company</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {res!.trucks!.map((t) => (
                  <tr key={`${t.row}-${t.unit_no}`}>
                    <td className="num">{t.row}</td>
                    <td className="mono"><b>{t.unit_no}</b></td>
                    <td>{t.company}</td>
                    <td><StatusCell status={t.status} changes={t.changes} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(res?.cards?.length ?? 0) > 0 && (
        <div className="panel">
          <div className="panel-head">
            <h2>Fuel cards ({res!.cards!.length})</h2>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="num">Row</th>
                  <th>Provider</th>
                  <th>Last 4</th>
                  <th>Truck</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {res!.cards!.map((c, i) => (
                  <tr key={i}>
                    <td className="num">{c.row}</td>
                    <td>{c.provider}</td>
                    <td className="mono">{c.last4}</td>
                    <td className="mono">{c.truck}</td>
                    <td><StatusCell status={c.status} changes={c.changes} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(res?.drivers?.length ?? 0) > 0 && (
        <div className="panel">
          <div className="panel-head">
            <h2>Drivers ({res!.drivers!.length})</h2>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="num">Row</th>
                  <th>Name</th>
                  <th>Company</th>
                  <th>Truck</th>
                  <th>Seat</th>
                  <th>Pay</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {res!.drivers!.map((d, i) => (
                  <tr key={i}>
                    <td className="num">{d.row}</td>
                    <td><b>{d.full_name}</b></td>
                    <td>{d.company}</td>
                    <td className="mono">{d.truck}</td>
                    <td className="small muted">{d.seat}</td>
                    <td className="mono">{d.pay}</td>
                    <td><StatusCell status={d.status} changes={d.changes} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(res?.trailers?.length ?? 0) > 0 && (
        <div className="panel">
          <div className="panel-head">
            <h2>Trailers ({res!.trailers!.length})</h2>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="num">Row</th>
                  <th>Trailer</th>
                  <th>Type</th>
                  <th>Owned by</th>
                  <th>Usually on truck</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {res!.trailers!.map((tr, i) => (
                  <tr key={i}>
                    <td className="num">{tr.row}</td>
                    <td className="mono"><b>{tr.number}</b></td>
                    <td className="small">{tr.type}</td>
                    <td className="small">{tr.owned_by}</td>
                    <td className="mono">{tr.truck}</td>
                    <td><StatusCell status={tr.status} changes={tr.changes} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
