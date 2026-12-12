import Link from "next/link";
import { db, has } from "@/lib/auth";
import { CATEGORY_LABEL, DOC_TYPES, typeLabel } from "@/lib/documents";
import { date } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { readWithAI } from "../inbox/actions";

export const metadata = { title: "Documents" };

export default async function Documents(props: PageProps<"/documents">) {
  const sp = await props.searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const cat = str("cat"), q = str("q"), truck = str("truck"), person = str("person"), view = str("view");
  const d = await db(async (qq, u) => ({
    u,
    docs: await qq<{ id: number; title: string; category: string; doc_type: string; mime: string; size_bytes: number; expires_on: string | null; created_at: Date; expired: boolean;
      unit_no: string | null; truck_id: number | null; full_name: string | null; person_id: number | null; load_number: string | null; load_id: number | null; uploader: string | null }>(
      `select d.id, d.title, d.category, d.doc_type, d.mime, d.size_bytes, d.expires_on, d.created_at, d.expires_on < current_date expired, t.unit_no, d.truck_id, p.full_name, d.person_id,
              coalesce(l.load_number, l.trip_id) load_number, d.load_id, us.name uploader
         from documents d left join trucks t on t.id = d.truck_id left join people p on p.id = d.person_id
         left join loads l on l.id = d.load_id left join users us on us.id = d.created_by
        where not d.archived and ($1 = '' or d.category = $1)
          and ($2 = '' or d.title ilike '%' || $2 || '%' or d.file_name ilike '%' || $2 || '%' or d.text_content ilike '%' || $2 || '%' or d.notes ilike '%' || $2 || '%')
          and ($3 = '' or d.truck_id = $3::bigint) and ($4 = '' or d.person_id = $4::bigint)
          and ($5 <> 'expiring' or (d.expires_on is not null and d.expires_on <= current_date + 60))
        order by ${view === "expiring" ? "d.expires_on" : "d.created_at desc"} limit 300`, [cat, q, truck, person, view]),
    counts: await qq<{ category: string; n: number }>("select category, count(*)::int n from documents where not archived group by 1"),
    expiring: (await qq<{ n: number }>("select count(*)::int n from expirations where expires_on <= current_date + 30"))[0].n,
    trucks: await qq<{ id: number; unit_no: string }>("select id, unit_no from trucks where active order by unit_no"),
    people: await qq<{ id: number; full_name: string }>("select id, full_name from people where active order by full_name"),
  }), "documents.view");
  const total = d.counts.reduce((s, c) => s + c.n, 0);
  const link = (extra: Record<string, string>) => `/documents?${new URLSearchParams({ ...Object.fromEntries(Object.entries({ cat, q, truck, person, view }).filter(([, v]) => v)), ...extra })}`;
  return (
    <>
      <PageHeader title="Documents" showFilters={false} />
      {sp.docsaved && <div className="success" style={{ marginBottom: 12 }}>Uploaded {String(sp.docsaved)} file(s).</div>}
      {sp.docerror && <div className="error" style={{ marginBottom: 12 }}>{String(sp.docerror)}</div>}
      <div className="grid g-wide">
        <div className="stack">
          <div className="row">
            <div className="seg">
              <a href={link({ cat: "" })} className={!cat ? "on" : ""}>All ({total})</a>
              {Object.keys(CATEGORY_LABEL).map((c) => <a key={c} href={link({ cat: c })} className={cat === c ? "on" : ""}>{CATEGORY_LABEL[c]} ({d.counts.find((x) => x.category === c)?.n ?? 0})</a>)}
            </div>
            <a className={`btn small ${view === "expiring" ? "primary" : ""}`} href={link({ view: view === "expiring" ? "" : "expiring" })}>Expiring soon</a>
          </div>
          <form className="row">
            {cat && <input type="hidden" name="cat" value={cat} />}
            <input name="q" placeholder="Search title, file name, notes, text inside" defaultValue={q} style={{ flex: 1 }} />
            <select name="truck" defaultValue={truck}><option value="">Any truck</option>{d.trucks.map((t) => <option key={t.id} value={t.id}>{t.unit_no}</option>)}</select>
            <select name="person" defaultValue={person}><option value="">Any person</option>{d.people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select>
            <button className="small">Filter</button>
          </form>
          <div className="panel">
            {d.docs.length === 0 ? <div className="empty"><b>No documents{q || cat || truck || person ? " match" : " yet"}</b>Upload registrations, insurance, licenses, rate confirmations, BOLs and receipts — each linked to its truck, driver or load.</div> : (
              <div className="table-wrap"><table>
                <thead><tr><th>Document</th><th>Type</th><th>Linked to</th><th>Expires</th><th>Added</th></tr></thead>
                <tbody>{d.docs.map((x) => (
                  <tr key={x.id}>
                    <td><a href={`/api/documents/${x.id}`} target="_blank" rel="noreferrer">{x.title}</a> <a className="faint small" href={`/api/documents/${x.id}?download=1`}>download</a>
                      {x.category === "load" || x.category === "financial" ? <form action={readWithAI.bind(null, x.id)} style={{ display: "inline" }}><button className="small" style={{ marginLeft: 6, padding: "1px 7px" }} title="Read this with AI into the AI inbox">Read with AI</button></form> : null}</td>
                    <td className="small">{CATEGORY_LABEL[x.category]} · {typeLabel(x.category, x.doc_type)}</td>
                    <td className="small">
                      {x.truck_id && <Link href={`/trucks/${x.truck_id}?tab=docs`}>Truck {x.unit_no} </Link>}
                      {x.person_id && <Link href={`/people/${x.person_id}?tab=docs`}>{x.full_name} </Link>}
                      {x.load_id && <Link href={`/dispatch/loads/${x.load_id}`}>Load {x.load_number}</Link>}
                    </td>
                    <td className="small">{x.expires_on ? <span className={x.expired ? "neg" : ""}>{date(x.expires_on)}</span> : <span className="faint">—</span>}</td>
                    <td className="small muted">{date(x.created_at.toISOString())} · {x.uploader ?? "—"}</td>
                  </tr>))}</tbody>
              </table></div>
            )}
          </div>
        </div>
        <div className="stack">
          {d.expiring > 0 && <Link href="/documents?view=expiring" className="panel" style={{ borderColor: "rgba(255,155,87,.4)" }}><h2 className="neg">{d.expiring} item{d.expiring === 1 ? "" : "s"} expire within 30 days</h2><p className="muted small" style={{ marginBottom: 0 }}>Registrations, insurance, licenses, medical cards and documents.</p></Link>}
          {has(d.u, "documents.create", "documents.edit") && (
            <div className="panel">
              <h2>Upload</h2>
              <form action="/api/documents" method="post" encType="multipart/form-data" className="stack mt">
                <input type="hidden" name="back" value="/documents" />
                <div className="field"><label>Category and type</label>
                  <select name="doc_type_combo" required defaultValue="" id="combo">
                    <option value="" disabled>Choose…</option>
                    {Object.entries(DOC_TYPES).map(([c, types]) => <optgroup key={c} label={CATEGORY_LABEL[c]}>{types.map((t) => <option key={c + t.value} value={`${c}:${t.value}`}>{t.label}</option>)}</optgroup>)}
                  </select>
                </div>
                <div className="field"><label>Truck</label><select name="truck_id" defaultValue=""><option value="">—</option>{d.trucks.map((t) => <option key={t.id} value={t.id}>{t.unit_no}</option>)}</select></div>
                <div className="field"><label>Person</label><select name="person_id" defaultValue=""><option value="">—</option>{d.people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></div>
                <div className="field"><label>Title (optional)</label><input name="title" /></div>
                <div className="field"><label>Expires (if any)</label><input type="date" name="expires_on" /></div>
                <div className="field"><label>File(s)</label><input type="file" name="file" multiple required accept=".pdf,image/*,.doc,.docx,.xls,.xlsx,.csv,.txt" /></div>
                <button className="primary">Upload</button>
              </form>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
