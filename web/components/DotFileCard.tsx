import { db, has } from "@/lib/auth";
import { date } from "@/lib/format";
import { uploadState } from "@/components/DocsPanel";
import { applyDocumentDate } from "@/app/(app)/compliance/actions";

export const DOT_STATUS: Record<string, { label: string; tone: string }> = {
  missing: { label: "Missing", tone: "high" }, expired: { label: "Expired", tone: "high" }, due_soon: { label: "Due soon", tone: "med" },
  no_copy: { label: "No copy on file", tone: "med" }, ok: { label: "OK", tone: "ok" },
};
/** Papers whose date also sits on the driver or truck record, where dispatch reads it. */
const ON_RECORD = new Set(["license", "medical_card", "registration", "insurance", "inspection"]);

type Item = { key: string; requirement: string; rule: string; document_id: number | null; valid_until: string | null; status: string; paper_expires: string | null; record_expires: string | null; months: number | null };

/** What a DOT audit asks for in one driver's or truck's file, with an upload form for each paper. */
export async function DotFileCard({ subject, id }: { subject: "driver" | "truck"; id: number }) {
  const { items, canAdd, canEdit } = await db(async (q, u) => ({
    canAdd: has(u, "documents.create", "documents.edit"),
    canEdit: has(u, subject === "driver" ? "drivers.edit" : "fleet.edit"),
    items: await q<Item>(
      `select f.key, f.requirement, f.rule, f.document_id, f.valid_until::text, f.status, d.expires_on::text paper_expires, coalesce(c.months, r.months) months,
              (case f.key ${subject === "driver" ? "when 'license' then s.license_expires when 'medical_card' then s.medical_card_expires"
                : "when 'registration' then s.registration_expires when 'insurance' then s.insurance_expires when 'inspection' then s.inspection_expires"} end)::text record_expires
         from dot_file f join ${subject === "driver" ? "people" : "trucks"} s on s.id = f.subject_id join app.dot_requirements() r on r.key = f.key
         left join compliance_settings c on c.key = f.key left join documents d on d.id = f.document_id
        where f.subject = $1 and f.subject_id = $2 order by array_position(array['expired','missing','due_soon','no_copy','ok'], f.status), f.requirement`, [subject, id]),
  }));
  const { saved, err, back } = await uploadState();
  const open = items.filter((x) => x.status === "missing" || x.status === "expired").length;
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>DOT file</h2>
        <span className="muted small">{items.length === 0 ? "" : open ? `${open} of ${items.length} missing or expired` : `nothing missing or expired`}</span>
      </div>
      {saved && <div className="success small" style={{ marginBottom: 10 }}>Uploaded {saved} file{saved === "1" ? "" : "s"}.</div>}
      {err && <div className="error small" style={{ marginBottom: 10 }}>{err}</div>}
      {items.length === 0 ? <p className="muted">No checklist for this {subject}: the list covers active {subject === "driver" ? "drivers and anyone with a CDL on file" : "trucks"}.</p> : (
        <div>{items.map((x, i) => {
          const st = DOT_STATUS[x.status] ?? { label: x.status, tone: "" };
          const newer = canEdit && ON_RECORD.has(x.key) && x.document_id && x.paper_expires && (!x.record_expires || x.paper_expires > x.record_expires);
          return (
            <div key={x.key} style={{ padding: "10px 0", borderTop: i ? "1px solid var(--line)" : 0 }}>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div style={{ minWidth: 0 }}>{x.requirement}<div className="small faint">{x.rule}</div></div>
                <div style={{ textAlign: "right", flexShrink: 0 }}>
                  <span className={`badge ${st.tone}`}>{st.label}</span>
                  {x.valid_until && <div className="small muted">until {date(x.valid_until)}</div>}
                </div>
              </div>
              {newer && (
                <form action={applyDocumentDate.bind(null, subject, id, x.key, x.document_id!, back)} style={{ marginTop: 6 }}>
                  <button className="small" title="Dispatch checks the date on the record, not the paper">Use {date(x.paper_expires)} for dispatch{x.record_expires ? ` (now ${date(x.record_expires)})` : ""}</button>
                </form>
              )}
              <div className="row small" style={{ gap: 14, alignItems: "flex-start", marginTop: 4 }}>
                {x.document_id && <a href={`/api/documents/${x.document_id}`} target="_blank" rel="noreferrer">Open paper</a>}
                {canAdd && (
                  <details style={{ flex: 1, minWidth: 0 }}>
                    <summary style={{ cursor: "pointer", color: "var(--accent)" }}>{x.document_id ? "Upload a newer one" : "Upload"}</summary>
                    <form action="/api/documents" method="post" encType="multipart/form-data" className="form mt">
                      <input type="hidden" name="category" value={subject} /><input type="hidden" name="doc_type" value={x.key} />
                      <input type="hidden" name={subject === "driver" ? "person_id" : "truck_id"} value={id} /><input type="hidden" name="back" value={back} />
                      <div className="field full"><label htmlFor={`f-${x.key}`}>File or photo</label><input id={`f-${x.key}`} type="file" name="file" accept=".pdf,image/*" required /></div>
                      <div className="field"><label htmlFor={`i-${x.key}`}>Date on the paper</label><input id={`i-${x.key}`} type="date" name="issued_on" required={x.months != null} />
                        {x.months != null && <span className="hint">Good for {x.months} months from this date, unless you give an expiry date</span>}</div>
                      <div className="field"><label htmlFor={`e-${x.key}`}>Expires (if it says so)</label><input id={`e-${x.key}`} type="date" name="expires_on" /></div>
                      <div className="full"><button className="primary small">Upload</button></div>
                    </form>
                  </details>
                )}
              </div>
            </div>
          );
        })}</div>
      )}
    </div>
  );
}
