import Link from "next/link";
import { db, has } from "@/lib/auth";
import { CATEGORY_LABEL, DOC_TYPES, typeLabel } from "@/lib/documents";
import { PageHeader } from "@/components/PageHeader";
import { readWithAI } from "../inbox/actions";
import { runPython } from "@/lib/python";
import { DocumentsTable, type DocumentRow } from "./DocumentsTable";

export const metadata = { title: "Documents" };

export default async function Documents(props: PageProps<"/documents">) {
  const sp = await props.searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const cat = str("cat"), q = str("q"), truck = str("truck"), person = str("person"), view = str("view");
  const d = await db(async (qq, u) => ({
    u,
    docs: await qq<{ id: number; title: string; category: string; doc_type: string; mime: string; size_bytes: number; expires_on: string | null; created_at: Date; expired: boolean;
      unit_no: string | null; truck_id: number | null; full_name: string | null; person_id: number | null; load_number: string | null; load_id: number | null; uploader: string | null }>(
      `select d.id, d.title, d.category, d.doc_type, d.mime, d.size_bytes, d.expires_on::text, d.created_at, d.expires_on < current_date expired, t.unit_no, d.truck_id, p.full_name, d.person_id,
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
  let passages: { source_kind?: string; document_id?: number; email_id?: number; load_id?: number; title: string; page_no: number; section_title?: string; text: string; from_addr?: string; unit_no?: string; full_name?: string; load_number?: string }[] = [];
  if (q.trim().length >= 2) {
    const truckUnit = truck ? d.trucks.find((t) => String(t.id) === truck)?.unit_no : undefined;
    const personName = person ? d.people.find((p) => String(p.id) === person)?.full_name : undefined;
    const args = ["search-chunks", "--query", q.trim()];
    if (truckUnit) args.push("--truck", truckUnit);
    if (personName) args.push("--person", personName);
    const r = await runPython(args, d.u.id).catch(() => null);
    const parsed = r?.ok ? (r.json as { passages?: typeof passages }) : null;
    if (Array.isArray(parsed?.passages)) passages = parsed.passages;
  }
  const total = d.counts.reduce((s, c) => s + c.n, 0);
  const link = (extra: Record<string, string>) => `/documents?${new URLSearchParams({ ...Object.fromEntries(Object.entries({ cat, q, truck, person, view }).filter(([, v]) => v)), ...extra })}`;
  const serialized: DocumentRow[] = d.docs.map((x) => ({
    ...x,
    created_at: x.created_at.toISOString(),
    category_label: CATEGORY_LABEL[x.category] ?? x.category,
    type_label: typeLabel(x.category, x.doc_type),
  }));

  return (
    <>
      <PageHeader title="Documents" showFilters={false} />
      {sp.docsaved && <div className="success" style={{ marginBottom: 12 }}>Uploaded {String(sp.docsaved)} file(s).</div>}
      {sp.docerror && <div className="error" style={{ marginBottom: 12 }}>{String(sp.docerror)}</div>}
      <div className="grid g-wide">
        <div className="stack">
          <div className="row">
            <div className="seg">
              <Link href={link({ cat: "" })} className={!cat ? "on" : ""}>All ({total})</Link>
              {Object.keys(CATEGORY_LABEL).map((c) => <Link key={c} href={link({ cat: c })} className={cat === c ? "on" : ""}>{CATEGORY_LABEL[c]} ({d.counts.find((x) => x.category === c)?.n ?? 0})</Link>)}
            </div>
            <Link className={`btn small ${view === "expiring" ? "primary" : ""}`} href={link({ view: view === "expiring" ? "" : "expiring" })}>Expiring soon</Link>
          </div>
          <form className="row">
            {cat && <input type="hidden" name="cat" value={cat} />}
            <input name="q" placeholder="Search title, file name, notes, text inside" defaultValue={q} style={{ flex: 1 }} />
            <select name="truck" defaultValue={truck}><option value="">Any truck</option>{d.trucks.map((t) => <option key={t.id} value={t.id}>{t.unit_no}</option>)}</select>
            <select name="person" defaultValue={person}><option value="">Any person</option>{d.people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select>
            <button className="small">Filter</button>
          </form>
          <div className="panel">
            <DocumentsTable docs={serialized} readWithAIAction={readWithAI} />
          </div>
          {passages.length > 0 && (
            <div className="panel space-y-2.5">
              <div className="panel-head mb-0">
                <h2>Matching passages (documents, emails, load notes &amp; Telegram)</h2>
                <span className="badge">{passages.length} passage{passages.length === 1 ? "" : "s"}</span>
              </div>
              <div className="divide-y divide-[#27272A]">
                {passages.map((p, idx) => (
                  <div key={`${p.source_kind ?? "doc"}-${p.document_id ?? p.email_id ?? p.load_id ?? idx}-${p.page_no}-${idx}`} className="py-2 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      {p.source_kind === "load_note" && p.load_id ? (
                        <Link href={`/dispatch/loads/${p.load_id}`} className="font-medium text-zinc-100 hover:underline">
                          {p.title}
                        </Link>
                      ) : p.source_kind === "telegram" ? (
                        <Link href={`/telegram?tab=chat${p.load_number ? `&q=${encodeURIComponent(p.load_number)}` : ""}`} className="font-medium text-zinc-100 hover:underline">{p.title}</Link>
                      ) : p.source_kind === "email" ? (
                        <span className="font-medium text-zinc-100">
                          Email: {p.title}{p.from_addr ? ` (${p.from_addr})` : ""}
                        </span>
                      ) : (
                        <a
                          href={`/api/documents/${p.document_id}#page=${p.page_no}`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-zinc-100 hover:underline"
                        >
                          {p.title} · <span className="font-mono text-zinc-400">p. {p.page_no}</span>
                        </a>
                      )}
                      <span className="font-mono text-[11px] text-zinc-500">
                        {[p.load_number, p.unit_no, p.full_name, p.section_title].filter(Boolean).join(" · ")}
                      </span>
                    </div>
                    <p className="text-zinc-300 leading-relaxed line-clamp-3">{p.text}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="stack">
          {d.expiring > 0 && (
            <Link href="/documents?view=expiring" className="panel border-amber-500/40">
              <h2 className="text-amber-400">{d.expiring} item{d.expiring === 1 ? "" : "s"} expire within 30 days</h2>
              <p className="muted small mt-1">Registrations, insurance, licenses, medical cards and documents.</p>
            </Link>
          )}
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
