import Link from "next/link";
import { db, has } from "@/lib/auth";
import { date, dateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { KeepForm } from "@/components/KeepForm";
import { LiveRefresh } from "@/components/Live";
import { AnnouncementList, myAnnouncements } from "@/components/Announcements";
import { sendAnnouncement, withdrawAnnouncement } from "./actions";

export const metadata = { title: "Announcements" };

type Sent = { id: number; title: string; body: string; audience: string; company: string | null; needs_confirm: boolean; expires_on: string | null; withdrawn_at: Date | null; created_at: Date; sent_by: string | null };
type Person = { name: string; person_id: number | null; has_login: boolean; has_telegram: boolean; confirmed_at: Date | null; via: string | null };
const TO: Record<string, string> = { everyone: "Everyone", drivers: "All drivers", office: "Office staff" };

export default async function Announcements(props: PageProps<"/announcements">) {
  const sp = await props.searchParams;
  const open = typeof sp.open === "string" && /^\d{1,15}$/.test(sp.open) ? Number(sp.open) : null;
  const d = await db(async (q, u) => {
    const send = has(u, "employees.edit", "drivers.edit", "settings.edit"), see = send || has(u, "employees.view");
    return {
      send, see, mine: await myAnnouncements(q), tz: (await q<{ tz: string }>("select app.org_tz() tz"))[0].tz,
      companies: send ? await q<{ id: number; short_name: string }>("select id, short_name from entities where active order by short_name") : [],
      sent: see ? await q<Sent>(
        `select a.id, a.title, a.body, a.audience, e.short_name company, a.needs_confirm, a.expires_on, a.withdrawn_at, a.created_at, u.name sent_by
           from announcements a left join entities e on e.id = a.entity_id left join users u on u.id = a.created_by order by a.created_at desc limit 100`) : [],
      people: see && open ? await q<Person>("select name, person_id, has_login, has_telegram, confirmed_at, via from app.announcement_status($1)", [open]) : [],
    };
  });
  const a = d.sent.find((x) => x.id === open), confirmed = d.people.filter((p) => p.confirmed_at).length, lost = d.people.filter((p) => !p.has_login && !p.has_telegram);
  return (
    <>
      <LiveRefresh topics={["notifications"]} wait={2000} />
      <PageHeader title="Announcements" showFilters={false} />
      <div className={d.see ? "grid g-wide" : ""}>
        <div className="stack">
          {a && (
            <div className="panel">
              <div className="panel-head"><h2>{a.title}</h2>{a.needs_confirm && <span className="muted small">{confirmed} of {d.people.length} confirmed</span>}</div>
              <div className="small faint">{a.company ? `Drivers of ${a.company}` : TO[a.audience]} · {a.sent_by} · {dateTime(a.created_at, d.tz)}{a.expires_on && ` · shown until ${date(a.expires_on)}`}</div>
              <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }} className="mt">{a.body}</p>
              {a.withdrawn_at ? <div className="notice mt">Withdrawn {dateTime(a.withdrawn_at, d.tz)}. Nobody sees it in ABN any more.</div> : <>
                {lost.length > 0 && <div className="notice mt">{lost.length === 1 ? `${lost[0].name} didn’t get this` : `${lost.length} people didn’t get this`}: no ABN login and no Telegram. {lost.length > 1 && `${lost.slice(0, 8).map((p) => p.name).join(", ")}${lost.length > 8 ? "…" : "."} `}Call them, or link their Telegram on the driver’s page.</div>}
                <div className="table-wrap mt"><table><thead><tr><th>Name</th><th>Sent to</th>{a.needs_confirm && <th>Confirmed</th>}</tr></thead>
                  <tbody>{d.people.map((p, i) => (
                    <tr key={i}><td>{p.person_id ? <Link href={`/people/${p.person_id}`}>{p.name}</Link> : p.name}</td>
                      <td className="small muted">{[p.has_login && "ABN", p.has_telegram && "Telegram"].filter(Boolean).join(", ") || <span className="badge med">not reached</span>}</td>
                      {a.needs_confirm && <td className="small">{p.confirmed_at ? `${dateTime(p.confirmed_at, d.tz)}${p.via === "telegram" ? " in Telegram" : ""}` : <span className="faint">not yet</span>}</td>}</tr>))}</tbody></table></div>
                {d.send && <form action={withdrawAnnouncement.bind(null, a.id)} className="mt"><button className="danger small">Withdraw</button> <span className="small faint">Removes it from ABN. A Telegram message already delivered stays in the chat.</span></form>}
              </>}
            </div>
          )}
          <div className="panel"><h2>For you</h2><div className="mt">{d.mine.length ? <AnnouncementList items={d.mine} tz={d.tz} /> : <p className="muted">No announcements.</p>}</div></div>
        </div>
        {d.see && (
          <div className="stack">
            {d.send && (
              <div className="panel">
                <h2>New announcement</h2>
                <KeepForm action={sendAnnouncement} submit="Send now" className="stack mt">
                  <div className="field"><label htmlFor="audience">To</label><select id="audience" name="audience" defaultValue="drivers">
                    <option value="drivers">All drivers</option>{d.companies.length > 1 && d.companies.map((c) => <option key={c.id} value={`drivers:${c.id}`}>Drivers of {c.short_name}</option>)}
                    <option value="office">Office staff</option><option value="everyone">Everyone</option></select></div>
                  <div className="field"><label htmlFor="title">Title</label><input id="title" name="title" maxLength={200} required /></div>
                  <div className="field"><label htmlFor="body">Message</label><textarea id="body" name="body" rows={6} maxLength={3000} required /><span className="hint">Sent as written, also to Telegram. It can’t be edited afterwards.</span></div>
                  <label className="check"><input type="checkbox" name="needs_confirm" /> Ask everyone to tap “I read it” (one reminder the next day)</label>
                  <div className="field"><label htmlFor="expires_on">Show until (optional)</label><input id="expires_on" name="expires_on" type="date" /></div>
                </KeepForm>
              </div>
            )}
            <div className="panel">
              <h2>Sent</h2>
              {d.sent.length === 0 ? <p className="muted">Nothing sent yet.</p> : (
                <table className="mt"><tbody>{d.sent.map((s) => (
                  <tr key={s.id}><td><Link href={`/announcements?open=${s.id}`}>{s.title}</Link>{s.withdrawn_at && <> <span className="badge">withdrawn</span></>}<div className="small faint">{s.company ? `Drivers of ${s.company}` : TO[s.audience]} · {dateTime(s.created_at, d.tz)}</div></td></tr>))}</tbody></table>)}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
