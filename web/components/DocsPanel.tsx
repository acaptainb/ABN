import { db, has } from "@/lib/auth";
import { DOC_TYPES, typeLabel } from "@/lib/documents";
import { date } from "@/lib/format";
import { headers } from "next/headers";
import { IconFileText, IconPhoto, IconUpload } from "@tabler/icons-react";

type Link = { truck_id?: number; person_id?: number; load_id?: number; entity_id?: number; accident_id?: number; inspection_id?: number };

/** Where an upload form returns to (this page), and what the last upload said. */
export async function uploadState() {
  const url = new URL((await headers()).get("x-abn-path") ?? "/documents", "http://x");
  const saved = url.searchParams.get("docsaved"), err = url.searchParams.get("docerror");
  url.searchParams.delete("docsaved"); url.searchParams.delete("docerror");
  return { saved, err, back: url.pathname + url.search };
}

/** Documents attached to one record, with an upload form. Used on truck, driver and load pages. */
export async function DocsPanel({ link, category, title = "Documents", hint, docTypes }: { link: Link; category: string; title?: string; hint?: string; docTypes?: string[] }) {
  const [col, val] = Object.entries(link)[0];
  const d = await db(async (q, u) => ({
    canSee: has(u, "documents.view"),
    canAdd: has(u, "documents.create", "documents.edit"),
    docs: has(u, "documents.view") ? await q<{ id: number; title: string; doc_type: string; category: string; mime: string; expires_on: string | null; created_at: Date; expired: boolean; soon: boolean; old: number | null }>(
      `select id, title, doc_type, category, mime, expires_on, created_at, expires_on < current_date expired, expires_on < current_date + 30 soon, replaces_id old from documents where ${col} = $1 and not archived order by created_at desc limit 50`, [val]) : [],
  }));
  if (!d.canSee) return null;
  const { saved, err, back } = await uploadState();
  return (
    <div className="panel">
      <div className="panel-head"><h2>{title}</h2>{hint && <span className="muted small">{hint}</span>}</div>
      {saved && <div className="success small" style={{ marginBottom: 10 }}>Uploaded {saved} file{saved === "1" ? "" : "s"}.</div>}
      {err && <div className="error small" style={{ marginBottom: 10 }}>{err}</div>}
      {d.docs.length === 0 ? <p className="muted small">No documents yet.</p> : (
        <table><tbody>{d.docs.map((x) => (
          <tr key={x.id}>
            <td style={{ width: 22 }}>{x.mime.startsWith("image/") ? <IconPhoto size={16} /> : <IconFileText size={16} />}</td>
            <td><a href={`/api/documents/${x.id}`} target="_blank" rel="noreferrer">{x.title}</a> <span className="faint small">{typeLabel(x.category, x.doc_type)}</span>{x.old && <> <a className="small" href={`/api/documents/${x.old}`} target="_blank" rel="noreferrer">previous version</a></>}</td>
            <td className="small num">{x.expires_on ? <span className={x.expired ? "neg" : x.soon ? "badge warn" : "muted"}>expires {date(x.expires_on)}</span> : <span className="faint">{date(x.created_at.toISOString())}</span>}</td>
          </tr>))}</tbody></table>
      )}
      {d.canAdd && (
        <details className="mt">
          <summary className="small" style={{ cursor: "pointer", color: "var(--accent)" }}><IconUpload size={14} style={{ display: "inline", verticalAlign: -2 }} /> Upload</summary>
          <form action="/api/documents" method="post" encType="multipart/form-data" className="form mt" style={{ gridTemplateColumns: "1fr 1fr" }}>
            <input type="hidden" name="category" value={category} />
            <input type="hidden" name={col} value={val} />
            <input type="hidden" name="back" value={back} />
            <div className="field"><label>Type</label><select name="doc_type">{DOC_TYPES[category].filter((t) => !docTypes || docTypes.includes(t.value)).map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></div>
            {d.docs.length > 0 && <div className="field full"><label>New version of (optional)</label><select name="replaces_id" defaultValue=""><option value="">It is a new paper</option>{d.docs.filter((x) => x.category === category).map((x) => <option key={x.id} value={x.id}>{typeLabel(x.category, x.doc_type)}: {x.title}</option>)}</select></div>}
            <div className="field"><label>Expires (if any)</label><input type="date" name="expires_on" /></div>
            <div className="field full"><label>File(s)</label><input type="file" name="file" multiple accept=".pdf,image/*,.doc,.docx,.xls,.xlsx,.csv,.txt" required /></div>
            <div className="full"><button className="primary small">Upload</button></div>
          </form>
        </details>
      )}
    </div>
  );
}
