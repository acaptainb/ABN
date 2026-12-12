import Link from "next/link";
import { notFound } from "next/navigation";
import { db, has, type Perm } from "@/lib/auth";
import { sectionByKey, secPerms } from "@/lib/admin-config";
import { PageHeader } from "@/components/PageHeader";
import { listSql } from "../lib";
import { fieldDisplay } from "../Field";

export default async function SectionList(props: PageProps<"/admin/[section]">) {
  const { section } = await props.params;
  const sp = await props.searchParams;
  const sec = sectionByKey(section);
  if (!sec) notFound();
  const search = typeof sp.q === "string" ? sp.q : "";
  const activeOnly = sp.all !== "1";
  const { rows, canEdit } = await db(async (q, u) => ({
    rows: await q<Record<string, unknown>>(listSql(sec, Boolean(search), activeOnly), search ? [`%${search}%`] : []),
    canEdit: has(u, secPerms(sec).create as Perm, secPerms(sec).edit as Perm),
  }), secPerms(sec).view as Perm, secPerms(sec).edit as Perm);
  const cols = sec.fields.filter((f) => f.list);
  const pk = sec.pk ?? "id";
  return (
    <>
      <PageHeader title={sec.title} showFilters={false}>
        {canEdit && sec.canCreate !== false && <Link className="btn primary" href={`/admin/${sec.key}/new`}>+ Add {sec.singular}</Link>}
      </PageHeader>
      <p className="muted" style={{ marginTop: -8 }}><Link href="/admin">Admin</Link> / {sec.description}</p>
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>Done: {String(sp.saved)}.</div>}
      <div className="panel">
        <form className="row" style={{ marginBottom: 12 }}>
          {sec.search && <input name="q" placeholder={`Search ${sec.title.toLowerCase()}…`} defaultValue={search} />}
          {sec.archive && (
            <label className="check small muted"><input type="checkbox" name="all" value="1" defaultChecked={!activeOnly} /> Show archived / ended</label>
          )}
          <button className="small">Apply</button>
          <span className="spacer" />
          <span className="muted small">{rows.length} shown</span>
        </form>
        {rows.length === 0 ? (
          <div className="empty"><b>No {sec.title.toLowerCase()} yet</b>{canEdit && sec.canCreate !== false && <Link href={`/admin/${sec.key}/new`}>Add the first {sec.singular}</Link>}</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr>{cols.map((c) => <th key={c.name} className={["money", "number", "percent"].includes(c.type) ? "num" : ""}>{c.label}</th>)}<th /></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const archived = (sec.archive === "active" && r.active === false) || (sec.archive === "end_date" && r.end_date && String(r.end_date) < new Date().toISOString().slice(0, 10));
                  return (
                    <tr key={String(r[pk])} style={archived ? { opacity: 0.55 } : undefined}>
                      {cols.map((c, i) => (
                        <td key={c.name} className={["money", "number", "percent"].includes(c.type) ? "num" : ""}>
                          {i === 0 ? <Link href={`/admin/${sec.key}/${encodeURIComponent(String(r[pk]))}`}>{fieldDisplay(c, r)}</Link> : fieldDisplay(c, r)}
                        </td>
                      ))}
                      <td className="small">{sec.detailLink && <Link href={sec.detailLink(r[pk] as number)}>View →</Link>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
