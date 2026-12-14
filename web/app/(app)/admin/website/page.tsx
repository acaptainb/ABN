import Link from "next/link";
import { db, has } from "@/lib/auth";
import { dateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { entitiesQ } from "@/lib/queries";
import { hireApplicant, saveWebsite, setApplicationStatus, setInquiryStatus } from "./actions";

export const metadata = { title: "Public website & recruiting" };

export default async function AdminWebsitePage(props: PageProps<"/admin/website">) {
  const sp = await props.searchParams;
  const d = await db(async (q, u) => {
    const [site] = await q<{
      slug: string; headline: string | null; about: string | null; services: string | null;
      lanes_served: string | null; equipment_summary: string | null; contact_phone: string | null;
      contact_email: string | null; hiring_open: boolean; hiring_pitch: string | null;
      announcements: string | null; published: boolean;
    }>("select * from org_sites limit 1");
    const inquiries = has(u, "dispatch.view", "settings.view")
      ? await q<{ id: number; kind: string; name: string; company: string | null; email: string | null; phone: string | null; lane: string | null; message: string; status: string; created_at: Date }>(
          "select * from website_inquiries order by status = 'new' desc, created_at desc limit 50",
        )
      : [];
    const apps = has(u, "drivers.view", "employees.view", "settings.view")
      ? await q<{ id: number; full_name: string; phone: string; email: string | null; cdl_number: string | null; cdl_state: string | null; years_exp: number | null; team_pref: string; home_city: string | null; home_state: string | null; notes: string | null; status: string; person_id: number | null; created_at: Date }>(
          "select * from driver_applications order by status = 'new' desc, created_at desc limit 50",
        )
      : [];
    const entities = await entitiesQ(q);
    return { u, site, inquiries, apps, entities };
  }, "settings.view", "dispatch.view", "drivers.view", "employees.view");

  const canEditSite = has(d.u, "settings.edit", "settings.manage");
  const canEditInq = has(d.u, "dispatch.edit", "settings.edit", "settings.manage");
  const canHire = has(d.u, "drivers.edit", "drivers.create");
  const defaultSlug = d.site?.slug ?? d.u.orgName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

  return (
    <>
      <PageHeader title="Public Website &amp; Recruiting" showFilters={false}>
        {d.site?.published && (
          <Link className="btn primary" href={`/site/${d.site.slug}`} target="_blank">
            Open public site ↗
          </Link>
        )}
      </PageHeader>
      <p className="muted small" style={{ marginTop: -8, marginBottom: 14 }}>
        <Link href="/admin">Admin</Link> / Manage your public carrier website, freight quote inquiries, and driver applications.
      </p>
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}

      <div className="stack">
        {has(d.u, "settings.view", "settings.edit", "settings.manage") && (
          <div className="panel">
            <div className="panel-head">
              <h2>Site settings</h2>
              <span className={`badge ${d.site?.published ? "ok" : "warn"}`}>
                {d.site?.published ? `Published (/site/${d.site.slug})` : "Draft (not public)"}
              </span>
            </div>
            <form action={saveWebsite} className="form mt">
              <div className="field">
                <label htmlFor="slug">URL slug *</label>
                <input id="slug" name="slug" defaultValue={defaultSlug} required placeholder="abn-logistics" />
                <span className="hint">Public address: /site/{defaultSlug || "your-slug"}</span>
              </div>
              <div className="field">
                <label htmlFor="contact_phone">Dispatch phone</label>
                <input id="contact_phone" name="contact_phone" defaultValue={d.site?.contact_phone ?? ""} placeholder="(555) 123-4567" />
              </div>
              <div className="field">
                <label htmlFor="contact_email">Dispatch / recruiting email</label>
                <input id="contact_email" name="contact_email" type="email" defaultValue={d.site?.contact_email ?? ""} placeholder="dispatch@company.com" />
              </div>
              <div className="field full">
                <label htmlFor="headline">Headline</label>
                <input id="headline" name="headline" defaultValue={d.site?.headline ?? ""} placeholder="Reliable Reefer & Interstate Freight Capacity" />
              </div>
              <div className="field full">
                <label htmlFor="about">About the company</label>
                <textarea id="about" name="about" rows={3} defaultValue={d.site?.about ?? ""} placeholder="Family-operated interstate carrier running late-model trucks and 53' reefers…" />
              </div>
              <div className="field">
                <label htmlFor="services">Services</label>
                <textarea id="services" name="services" rows={3} defaultValue={d.site?.services ?? ""} placeholder="Temperature-controlled FTL, dedicated lanes, live broker tracking…" />
              </div>
              <div className="field">
                <label htmlFor="lanes_served">Lanes &amp; coverage</label>
                <textarea id="lanes_served" name="lanes_served" rows={3} defaultValue={d.site?.lanes_served ?? ""} placeholder="Midwest ↔ Texas, Southeast, 48-state OTR…" />
              </div>
              <div className="field full">
                <label htmlFor="equipment_summary">Equipment summary</label>
                <input id="equipment_summary" name="equipment_summary" defaultValue={d.site?.equipment_summary ?? ""} placeholder="53' Reefers & Dry Vans · ELD & Live GPS" />
              </div>
              <div className="field full">
                <label htmlFor="hiring_pitch">Hiring pitch (shown above driver application)</label>
                <textarea id="hiring_pitch" name="hiring_pitch" rows={2} defaultValue={d.site?.hiring_pitch ?? ""} placeholder="Weekly direct deposit, 2024+ Freightliner & Volvo fleet, 24/7 dispatch support…" />
              </div>
              <div className="field full">
                <label htmlFor="announcements">Public announcement banner (optional)</label>
                <input id="announcements" name="announcements" defaultValue={d.site?.announcements ?? ""} placeholder="Now adding dedicated Midwest–TX reefer capacity for Q1." />
              </div>
              <div className="field">
                <label className="check">
                  <input type="checkbox" name="hiring_open" defaultChecked={d.site?.hiring_open ?? true} />
                  Accepting driver applications
                </label>
              </div>
              <div className="field">
                <label className="check">
                  <input type="checkbox" name="published" defaultChecked={d.site?.published ?? false} />
                  Publish website publicly
                </label>
              </div>
              {canEditSite && (
                <div className="field full">
                  <button className="primary">Save website</button>
                </div>
              )}
            </form>
          </div>
        )}

        <div className="panel">
          <h2>Quote &amp; Contact Inquiries ({d.inquiries.length})</h2>
          {d.inquiries.length === 0 ? (
            <p className="muted small mt">No website inquiries yet.</p>
          ) : (
            <table className="mt">
              <thead>
                <tr>
                  <th>When</th><th>From</th><th>Lane / Details</th><th>Status</th>{canEditInq && <th></th>}
                </tr>
              </thead>
              <tbody>
                {d.inquiries.map((q) => (
                  <tr key={q.id}>
                    <td className="small muted font-mono">{dateTime(q.created_at)}</td>
                    <td>
                      <b>{q.name}</b>{q.company ? ` · ${q.company}` : ""}
                      <div className="small muted">{[q.email, q.phone].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td className="small">
                      <span className="badge info" style={{ marginRight: 6 }}>{q.kind}</span>
                      {q.lane && <b>{q.lane} — </b>}
                      {q.message}
                    </td>
                    <td><span className={`badge ${q.status === "new" ? "warn" : q.status === "closed" ? "ok" : "info"}`}>{q.status}</span></td>
                    {canEditInq && (
                      <td className="num">
                        <div className="row" style={{ gap: 4, justifyContent: "flex-end" }}>
                          {q.status !== "contacted" && (
                            <form action={setInquiryStatus.bind(null, q.id, "contacted")}><button className="btn small">Contacted</button></form>
                          )}
                          {q.status !== "closed" && (
                            <form action={setInquiryStatus.bind(null, q.id, "closed")}><button className="btn small">Close</button></form>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="panel">
          <h2>Driver Applications ({d.apps.length})</h2>
          {d.apps.length === 0 ? (
            <p className="muted small mt">No driver applications yet.</p>
          ) : (
            <table className="mt">
              <thead>
                <tr>
                  <th>When</th><th>Applicant</th><th>CDL &amp; Experience</th><th>Status</th><th>Action</th>
                </tr>
              </thead>
              <tbody>
                {d.apps.map((a) => (
                  <tr key={a.id}>
                    <td className="small muted font-mono">{dateTime(a.created_at)}</td>
                    <td>
                      <b>{a.full_name}</b> ({a.team_pref.replace("_", "-")})
                      <div className="small muted">{[a.phone, a.email, a.home_city ? `${a.home_city}, ${a.home_state ?? ""}` : null].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td className="small">
                      <div className="font-mono">
                        {a.cdl_number ? `CDL ${a.cdl_number} (${a.cdl_state ?? "?"})` : "CDL not listed"}
                        {a.years_exp != null ? ` · ${a.years_exp} yrs` : ""}
                      </div>
                      {a.notes && <div className="muted">{a.notes}</div>}
                    </td>
                    <td>
                      <span className={`badge ${a.status === "hired" ? "ok" : a.status === "declined" ? "err" : a.status === "new" ? "warn" : "info"}`}>
                        {a.status}
                      </span>
                    </td>
                    <td>
                      {a.person_id ? (
                        <Link className="btn small" href={`/people/${a.person_id}`}>Driver profile →</Link>
                      ) : canHire && a.status !== "declined" ? (
                        <div className="stack" style={{ gap: 6 }}>
                          <form action={hireApplicant.bind(null, a.id)} className="row" style={{ gap: 4 }}>
                            <select name="entity_id" defaultValue={d.entities[0]?.id ?? ""} aria-label="Company">
                              {d.entities.map((e) => <option key={e.id} value={e.id}>{e.short_name}</option>)}
                            </select>
                            <select name="role" defaultValue={a.team_pref === "owner_op" ? "owner" : "driver"} aria-label="Role">
                              <option value="driver">Driver</option>
                              <option value="owner">Owner-op</option>
                            </select>
                            <button className="btn small primary">Hire</button>
                          </form>
                          <div className="row" style={{ gap: 4 }}>
                            {a.status === "new" && (
                              <form action={setApplicationStatus.bind(null, a.id, "reviewing")}><button className="btn small">Review</button></form>
                            )}
                            <form action={setApplicationStatus.bind(null, a.id, "declined")}><button className="btn small">Decline</button></form>
                          </div>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </>
  );
}
