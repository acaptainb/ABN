import Link from "next/link";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { db, has } from "@/lib/auth";
import { one } from "@/lib/filters";
import { dateTime, moneyExact, num } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { KeepForm } from "@/components/KeepForm";
import { LiveRefresh } from "@/components/Live";
import { dropFact, keepFact, removeWord, saveSender, saveWord, setListening } from "./actions";
import { ImportChat } from "./ImportChat";
import { followUp, KINDS, URGENT } from "./kinds";

export const metadata = { title: "Telegram" };

type Fact = { id: number; kind: string; summary: string; quote: string; happened_at: Date; status: string; truck_id: number | null; person_id: number | null; load_id: number | null; amount_cents: number | null; unit_no: string | null; who: string; load_ref: string | null;
  checks: { name: string; ok: boolean; detail: string }[]; talk: { id: number; who: string; at: string; text: string | null; media: string | null; here: boolean }[]; corrected: boolean };
type Msg = { id: number; sent_at: Date; who: string; confirmed: boolean; text: string | null; media: string | null; file: boolean; mime: string | null; file_name: string | null; unit_no: string | null; truck_id: number | null; load_id: number | null; load_ref: string | null; document_id: number | null; edited: boolean; lat: string | null; lon: string | null };
type Sender = { id: number; name: string; username: string | null; person_id: number | null; user_id: number | null; confirmed: boolean; ignored: boolean; n: number; last: Date | null; sample: string | null };
const TABS = ["found", "chat", "people", "learning", "setup"];
const PAGE = 25;

export default async function Telegram(props: PageProps<"/telegram">) {
  const sp = await props.searchParams;
  const tab = TABS.includes(one(sp.tab) ?? "") ? one(sp.tab)! : "found";
  const s = { kind: KINDS[one(sp.kind) ?? ""] ? one(sp.kind)! : "", show: one(sp.show) === "kept" ? "approved" : "new", q: (one(sp.q) ?? "").trim().slice(0, 200), truck: /^\d{1,15}$/.test(one(sp.truck) ?? "") ? one(sp.truck)! : "", sender: /^\d{1,15}$/.test(one(sp.sender) ?? "") ? one(sp.sender)! : "",
    page: Math.max(0, Math.min(10_000, Number(one(sp.page)) || 0)) };
  const d = await db(async (q, u) => ({
    owner: has(u, "settings.edit"), money: has(u, "finance.view", "settlements.view"),
    n: (await q<{ messages: number; first: Date | null; unread: number; open: number; unknown: number; tz: string; beat: string | null; beat_old: boolean }>(
      `select (select count(*)::int from telegram_messages) messages, (select min(sent_at) from telegram_messages) "first", (select count(*)::int from telegram_messages where read_at is null) unread,
              (select count(*)::int from telegram_facts where status = 'new') open, (select count(*)::int from telegram_senders where not confirmed) unknown, app.org_tz() tz,
              (select status from worker_heartbeats where worker = 'telegram' limit 1) beat, coalesce((select beat_at < now() - interval '5 minutes' from worker_heartbeats where worker = 'telegram' limit 1), true) beat_old`))[0],
    trucks: await q<{ id: number; unit_no: string }>("select id, unit_no from trucks where active or id in (select truck_id from telegram_facts where status = 'new') order by unit_no"),
    facts: tab === "found" ? await q<Fact>(
      `select f.id, f.kind, f.summary, f.quote, f.happened_at, f.status, f.truck_id, f.person_id, f.load_id, f.amount_cents, t.unit_no, coalesce(p.full_name, sd.name, 'Unknown') who, coalesce(l.load_number, l.trip_id) load_ref, f.checks, f.corrected,
              (select jsonb_agg(jsonb_build_object('id', c.id, 'who', coalesce(cp.full_name, cs.name, 'Unknown'), 'at', to_char(c.sent_at at time zone app.org_tz(), 'Mon FMDD HH24:MI'), 'text', coalesce(c.edits -> -1 ->> 'text', c.text), 'media', c.media, 'here', c.id = f.message) order by c.sent_at, c.id)
                 from telegram_messages c left join telegram_senders cs on cs.id = c.sender left join people cp on cp.id = cs.person_id and cs.confirmed where c.id = any(f.context)) talk
         from telegram_facts f join telegram_messages m on m.id = f.message left join telegram_senders sd on sd.id = m.sender left join trucks t on t.id = f.truck_id left join people p on p.id = f.person_id left join loads l on l.id = f.load_id
        where f.status = $1 and ($2 = '' or f.kind = $2) order by f.happened_at desc, f.id desc limit $3 offset $4`, [s.show, s.kind, PAGE + 1, s.page * PAGE]) : [],
    kinds: tab === "found" ? await q<{ kind: string; n: number }>("select kind, count(*)::int n from telegram_facts where status = $1 group by 1 order by 2 desc", [s.show]) : [],
    messages: tab === "chat" ? await q<Msg>(
      `select m.id, m.sent_at, coalesce(p.full_name, sd.name, 'Unknown') who, coalesce(sd.confirmed, false) confirmed, coalesce(m.edits -> -1 ->> 'text', m.text) "text", m.media, m.stored_path is not null file, m.mime, m.file_name, t.unit_no, m.truck_id, m.load_id, coalesce(l.load_number, l.trip_id) load_ref,
              m.document_id, m.edits is not null edited, m.lat, m.lon
         from telegram_messages m left join telegram_senders sd on sd.id = m.sender left join people p on p.id = sd.person_id and sd.confirmed left join trucks t on t.id = m.truck_id left join loads l on l.id = m.load_id
        where ($1 = '' or strpos(lower(concat_ws(' ', m.text, m.edits::text, m.file_name)), lower($1)) > 0) and ($2 = '' or m.truck_id = nullif($2, '')::bigint) and ($3 = '' or m.sender = nullif($3, '')::bigint)
        order by m.sent_at desc, m.id desc limit 101 offset $4`, [s.q, s.truck, s.sender, s.page * 100]) : [],
    senders: tab === "people" || tab === "chat" ? await q<Sender>(
      `select sd.id, sd.name, sd.username, sd.person_id, sd.user_id, sd.confirmed, sd.ignored, m.n, m.last, (select left(x.text, 90) from telegram_messages x where x.sender = sd.id and length(x.text) > 12 order by x.sent_at desc limit 1) sample
         from telegram_senders sd left join (select sender, count(*)::int n, max(sent_at) as last from telegram_messages group by 1) m on m.sender = sd.id order by sd.confirmed, m.n desc nulls last`) : [],
    people: tab === "people" ? await q<{ id: number; full_name: string }>("select id, full_name from people order by active desc, full_name") : [],
    users: tab === "people" ? await q<{ id: number; name: string }>("select id, name from users where active and person_id is null order by name") : [],
    words: tab === "learning" ? await q<{ id: number; word: string; meaning: string }>("select id, word, meaning from telegram_words order by lower(word)") : [],
    score: tab === "learning" ? await q<{ kind: string; right: number; corrected: number; wrong: number }>(
      `select proposed ->> 'kind' kind, count(*) filter (where status = 'approved' and not corrected)::int "right", count(*) filter (where status = 'approved' and corrected)::int corrected, count(*) filter (where status = 'rejected')::int wrong
         from telegram_facts where status <> 'new' group by 1 order by count(*) desc`) : [],
    weeks: tab === "learning" ? await q<{ week: string; n: number; good: number }>(
      `select to_char(date_trunc('week', reviewed_at), 'Mon FMDD') week, count(*)::int n, count(*) filter (where status = 'approved' and not corrected)::int good from telegram_facts where status <> 'new' and reviewed_at > now() - interval '12 weeks'
        group by date_trunc('week', reviewed_at) order by date_trunc('week', reviewed_at)`) : [],
    chats: tab === "setup" ? await q<{ id: number; title: string; listening: boolean; connected_at: Date | null; n: number; last: Date | null }>(
      "select c.id, c.title, c.listening, c.connected_at, count(m.id)::int n, max(m.sent_at) as last from telegram_chats c left join telegram_messages m on m.chat = c.id group by c.id order by c.title") : [],
    linked: tab === "setup" ? (await q<{ ok: boolean }>("select exists (select 1 from telegram_links where active and user_id = app.uid()) ok"))[0].ok : false,
  }), "dispatch.edit", "drivers.edit");
  const link = (extra: Record<string, string | number | null>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ tab: tab === "found" ? "" : tab, kind: s.kind, show: s.show === "approved" ? "kept" : "", q: s.q, truck: s.truck, sender: s.sender, ...extra })) if (v) p.set(k, String(v));
    return `/telegram${p.size ? `?${p}` : ""}`;
  };
  const ai = Boolean(process.env.OLLAMA_MODEL), token = Boolean(process.env.TELEGRAM_BOT_TOKEN), tz = d.n.tz;
  const folders = tab === "setup" && d.owner ? (await readdir(path.resolve(process.cwd(), "..", "data", "telegram-import"), { withFileTypes: true }).catch(() => [])).filter((x) => x.isDirectory() && !x.name.endsWith(".open") && !x.name.startsWith(".")).map((x) => x.name) : [];
  const judged = d.score.reduce((a, x) => ({ right: a.right + x.right, corrected: a.corrected + x.corrected, wrong: a.wrong + x.wrong }), { right: 0, corrected: 0, wrong: 0 }), all = judged.right + judged.corrected + judged.wrong;
  const tabs: [string, string][] = [["found", `Found (${d.n.open})`], ["chat", "Chat"], ["people", d.n.unknown ? `People (${d.n.unknown} to check)` : "People"], ["learning", "Learning"], ["setup", "Setup and old chat"]];
  const pages = (more: boolean, size: number) => (s.page > 0 || more ? <div className="row mt small">{s.page > 0 && <Link href={link({ page: s.page - 1 || null })}>← Newer</Link>}<span className="muted">{s.page * size + 1}–{(s.page + 1) * size}</span>{more && <Link href={link({ page: s.page + 1 })}>Older →</Link>}</div> : null);
  return (
    <>
      <LiveRefresh topics={["telegram"]} wait={4000} />
      <PageHeader title="Telegram" showFilters={false} />
      <nav className="tabs">{tabs.map(([k, l]) => <Link key={k} href={k === "found" ? "/telegram" : `/telegram?tab=${k}`} className={tab === k ? "on" : ""}>{l}</Link>)}</nav>
      {d.n.messages === 0 && tab !== "setup" && <div className="panel empty"><b>No messages yet</b>{d.owner ? <>Load the old group chat or connect the group under <Link href="/telegram?tab=setup">Setup and old chat</Link>.</> : "The owner can load the old group chat or connect the group."}</div>}

      {tab === "found" && d.n.messages > 0 && (
        <div className="stack">
          <div className="row">
            <div className="seg"><Link href={link({ show: null, kind: null })} className={s.show === "new" ? "on" : ""}>To check</Link><Link href={link({ show: "kept", kind: null })} className={s.show === "approved" ? "on" : ""}>Kept</Link></div>
            {d.kinds.length > 1 && <div className="row small">{d.kinds.map((k) => <Link key={k.kind} href={link({ kind: s.kind === k.kind ? null : k.kind })} className={`badge ${s.kind === k.kind ? "info" : ""}`}>{KINDS[k.kind]} {k.n}</Link>)}</div>}
            <span className="spacer" />
            <span className="small muted">{!ai ? "The local AI isn’t set up, so nothing new is read." : d.n.unread ? `The AI still has ${num(d.n.unread)} messages to read` : "The AI has read everything"}</span>
          </div>
          {s.show === "new" && d.facts.length > 0 && <p className="muted small" style={{ margin: 0 }}>The AI proposes, you decide. Correct what is wrong before you keep it: it learns from that.</p>}
          {d.facts.length === 0 && <div className="panel empty"><b>{s.show === "new" ? "Nothing to check" : "Nothing kept yet"}</b>{d.n.unread && ai && s.show === "new" ? "Facts appear here as the AI reads the chat." : ""}</div>}
          {d.facts.slice(0, PAGE).map((f) => {
            const next = followUp(f), bad = f.checks.filter((c) => !c.ok);
            return (
              <article key={f.id} className="panel">
                <div className="row small"><span className={`badge ${URGENT.has(f.kind) ? "high" : "info"}`}>{KINDS[f.kind]}</span><b>{f.who}</b>{f.unit_no && <Link href={`/trucks/${f.truck_id}`}>Truck {f.unit_no}</Link>}{f.load_id && <Link href={`/dispatch/loads/${f.load_id}`}>Load {f.load_ref ?? f.load_id}</Link>}
                  <span className="spacer" /><span className="faint">{dateTime(f.happened_at, tz)}, {f.happened_at.getFullYear()}</span></div>
                <blockquote style={{ margin: "8px 0", paddingLeft: 10, borderLeft: "2px solid var(--line-2)", overflowWrap: "anywhere" }}>{f.quote}</blockquote>
                {s.show === "new" ? (
                  <>
                    <KeepForm action={keepFact.bind(null, f.id)} submit="Keep" second={{ label: "Not worth keeping", action: dropFact.bind(null, f.id) }} className="fact-form">
                      <div className="field" style={{ gridColumn: "1 / -1" }}><label htmlFor={`s${f.id}`}>In English</label><input id={`s${f.id}`} name="summary" defaultValue={f.summary} maxLength={500} required /></div>
                      <div className="field"><label htmlFor={`k${f.id}`}>What</label><select id={`k${f.id}`} name="kind" defaultValue={f.kind}>{Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
                      <div className="field"><label htmlFor={`t${f.id}`}>Truck</label><select id={`t${f.id}`} name="truck_id" defaultValue={f.truck_id ?? ""}><option value="">None</option>{d.trucks.map((t) => <option key={t.id} value={t.id}>{t.unit_no}</option>)}</select></div>
                      <div className="field"><label htmlFor={`a${f.id}`}>Amount ($)</label><input id={`a${f.id}`} name="amount" inputMode="decimal" defaultValue={f.amount_cents ? (f.amount_cents / 100).toFixed(2) : ""} /></div>
                    </KeepForm>
                  </>
                ) : <div><b>{f.summary}</b>{f.amount_cents && <> · {moneyExact(f.amount_cents)}</>} {f.corrected && <span className="badge">corrected</span>}{next && <div className="small" style={{ marginTop: 6 }}><Link href={next.href}>{next.label}</Link></div>}</div>}
                {bad.length > 0 && <div className="small neg" style={{ marginTop: 8 }}>{bad.map((c) => `${c.name}: ${c.detail}`).join(" · ")}</div>}
                <details style={{ marginTop: 8 }}><summary className="small" style={{ cursor: "pointer", color: "var(--accent)" }}>Show the conversation</summary>
                  <div className="small" style={{ marginTop: 6 }}>{f.talk?.map((m) => <div key={m.id} style={{ padding: "3px 0", overflowWrap: "anywhere", opacity: m.here ? 1 : 0.75 }}><span className="faint">{m.at}</span> <b>{m.who}</b>: {m.text ?? `(${m.media})`}</div>)}</div></details>
              </article>);
          })}
          {pages(d.facts.length > PAGE, PAGE)}
        </div>
      )}

      {tab === "chat" && d.n.messages > 0 && (
        <div className="panel">
          <form className="row" action="/telegram"><input type="hidden" name="tab" value="chat" />
            <input name="q" defaultValue={s.q} placeholder="Word, load number…" aria-label="Search the chat" style={{ flex: 1, minWidth: 160 }} />
            <select name="sender" defaultValue={s.sender} aria-label="Person"><option value="">Everyone</option>{d.senders.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
            <select name="truck" defaultValue={s.truck} aria-label="Truck"><option value="">All trucks</option>{d.trucks.map((t) => <option key={t.id} value={t.id}>{t.unit_no}</option>)}</select>
            <button>Search</button></form>
          <p className="small faint" style={{ marginTop: 8 }}>{num(d.n.messages)} messages since {d.n.first ? d.n.first.toLocaleDateString("en-US", { month: "short", year: "numeric" }) : "—"}</p>
          {d.messages.length === 0 && <p className="muted">Nothing found.</p>}
          {d.messages.slice(0, 100).map((m) => (
            <div key={m.id} style={{ padding: "9px 0", borderTop: "1px solid var(--line)" }}>
              <div className="row small"><b>{m.who}</b>{m.unit_no && <Link href={link({ truck: m.truck_id, page: null })}>Truck {m.unit_no}</Link>}{m.load_id && <Link href={`/dispatch/loads/${m.load_id}`}>Load {m.load_ref ?? m.load_id}</Link>}{m.edited && <span className="faint">edited</span>}<span className="spacer" /><span className="faint">{dateTime(m.sent_at, tz)}, {m.sent_at.getFullYear()}</span></div>
              {m.text && <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{m.text}</div>}
              {m.file && m.media === "photo" && <a href={m.document_id ? `/api/documents/${m.document_id}` : `/api/telegram/media/${m.id}`} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element -- a private file behind the sign-in, not an optimizable asset */}
                <img src={`/api/telegram/media/${m.id}`} alt={`Photo from ${m.who}`} loading="lazy" style={{ maxHeight: 160, maxWidth: "100%", borderRadius: 4, marginTop: 6 }} /></a>}
              {m.file && m.media === "voice" && <audio controls preload="none" src={`/api/telegram/media/${m.id}`} style={{ marginTop: 6, height: 34, maxWidth: "100%" }} />}
              {m.file && m.media === "file" && <a className="small" href={`/api/telegram/media/${m.id}`} target="_blank" rel="noreferrer">{m.file_name ?? "File"}</a>}
              {m.media === "location" && m.lat && <a className="small" href={`https://www.google.com/maps/search/?api=1&query=${m.lat},${m.lon}`} target="_blank" rel="noreferrer">Location on the map</a>}
              {m.media && !["location"].includes(m.media) && !m.file && <span className="small faint">({m.media}, not saved)</span>}
              {m.document_id && <span className="badge ok" style={{ marginLeft: 6 }}>filed as a document</span>}
            </div>))}
          {pages(d.messages.length > 100, 100)}
        </div>
      )}

      {tab === "people" && d.n.messages > 0 && (
        <div className="panel">
          <p className="muted small" style={{ marginTop: 0 }}>Who is who. ABN guesses from the name; a message is linked to a driver’s truck and load only after you confirm.</p>
          <div className="table-wrap"><table><thead><tr><th>In Telegram</th><th>Last words</th><th className="num">Messages</th><th>In ABN</th></tr></thead>
            <tbody>{d.senders.map((x) => {
              const value = x.ignored ? "ignore" : x.person_id ? `p:${x.person_id}` : x.user_id ? `u:${x.user_id}` : "";
              return (
                <tr key={x.id}><td><Link href={`/telegram?tab=chat&sender=${x.id}`}>{x.name}</Link>{x.username && <div className="small faint">@{x.username}</div>}</td>
                  <td className="small muted" style={{ maxWidth: 320, overflowWrap: "anywhere" }}>{x.sample ?? "—"}</td><td className="num">{num(x.n ?? 0)}</td>
                  <td><KeepForm key={value} action={saveSender.bind(null, x.id)} submit={x.confirmed ? "Change" : value ? "Yes, confirm" : "Save"} className="row">
                    <select name="who" defaultValue={value} aria-label={`Who is ${x.name}`}><option value="">Not known</option>
                      <optgroup label="Drivers">{d.people.map((p) => <option key={p.id} value={`p:${p.id}`}>{p.full_name}</option>)}</optgroup>
                      {d.users.length > 0 && <optgroup label="Office">{d.users.map((p) => <option key={p.id} value={`u:${p.id}`}>{p.name}</option>)}</optgroup>}
                      <option value="ignore">Not from our company: don’t read</option></select>
                    {x.confirmed ? <span className="badge ok">confirmed</span> : value ? <span className="badge med">guess</span> : null}</KeepForm></td></tr>);
            })}</tbody></table></div>
        </div>
      )}

      {tab === "learning" && (
        <div className="grid g2">
          <div className="panel"><h2>How good is it?</h2>
            {all === 0 ? <p className="muted mt">Shown here after you have checked the first facts.</p> : <>
              <p className="mt"><b style={{ fontSize: 20 }}>{Math.round((judged.right / all) * 100)}%</b> kept without a change <span className="muted small">({judged.right} of {all}; {judged.corrected} corrected, {judged.wrong} thrown away)</span></p>
              <table className="mt"><thead><tr><th>What</th><th className="num">Right</th><th className="num">Corrected</th><th className="num">Wrong</th></tr></thead><tbody>{d.score.map((x) => <tr key={x.kind}><td>{KINDS[x.kind] ?? x.kind}</td><td className="num">{x.right}</td><td className="num">{x.corrected}</td><td className="num">{x.wrong}</td></tr>)}</tbody></table>
              {d.weeks.length > 1 && <table className="mt"><thead><tr><th>Week of</th><th className="num">Checked</th><th className="num">Right at once</th></tr></thead><tbody>{d.weeks.map((w) => <tr key={w.week}><td>{w.week}</td><td className="num">{w.n}</td><td className="num">{Math.round((w.good / w.n) * 100)}%</td></tr>)}</tbody></table>}</>}
            <p className="muted small mt">Before it reads a conversation, the AI looks at how you judged the most similar messages. Nothing leaves this computer.</p>
            {d.owner && all > 0 && <details className="mt"><summary className="small" style={{ cursor: "pointer" }}>Training a model of our own</summary>
              <p className="small muted mt">That needs a few thousand checked conversations. This file has the ones checked so far, in the usual format. It contains names and messages of your people: keep it on this computer.</p><a className="btn small" href="/api/telegram/training">Download the examples</a></details>}
          </div>
          <div className="panel"><h2>Our words</h2><p className="muted small mt">Nicknames, places and slang the AI can’t know, like “склади Аҳмад” = Prairie Cold in Joliet.</p>
            <KeepForm action={saveWord} submit="Add" className="form mt" clear><div className="field"><label htmlFor="word">Word</label><input id="word" name="word" maxLength={80} required /></div><div className="field"><label htmlFor="meaning">Means</label><input id="meaning" name="meaning" maxLength={200} required /></div></KeepForm>
            {d.words.length > 0 && <table className="mt"><tbody>{d.words.map((w) => <tr key={w.id}><td><b>{w.word}</b></td><td>{w.meaning}</td><td className="num"><form action={removeWord.bind(null, w.id)}><button className="small danger" aria-label={`Remove ${w.word}`}>✕</button></form></td></tr>)}</tbody></table>}</div>
        </div>
      )}

      {tab === "setup" && (
        <div className="grid g2">
          <div className="panel"><h2>1. The old chat</h2>
            <ol className="small mt" style={{ paddingLeft: 18, listStyle: "decimal", lineHeight: 1.7 }}>
              <li>Open the group in <b>Telegram Desktop</b> (from desktop.telegram.org; the Mac App Store version can’t export).</li><li>⋮ → <b>Export chat history</b>. Tick Photos and Files, raise the size limit, choose the format <b>JSON</b>.</li>
              <li>Compress the folder to a zip and choose it here. Very large? Copy the folder into <span className="mono">data/telegram-import</span> on the ABN computer instead.</li></ol>
            {d.owner ? <div className="mt"><ImportChat folders={folders} /></div> : <p className="muted mt">Only someone who may change the company settings can load a chat.</p>}</div>
          <div className="panel"><h2>2. New messages</h2>
            <ul className="stack mt" style={{ gap: 8, listStyle: "none", padding: 0 }}>
              <li><span className={`badge ${token ? "ok" : "med"}`}>{token ? "done" : "to do"}</span> Make a bot with @BotFather and put its token into ABN’s settings file as <span className="mono small">TELEGRAM_BOT_TOKEN</span>, then restart ABN. Never send the token to anyone.</li>
              <li><span className="badge">check</span> In @BotFather: /setprivacy → your bot → <b>Disable</b>. Otherwise it can’t see the messages of a group.</li>
              <li><span className={`badge ${d.linked ? "ok" : "med"}`}>{d.linked ? "done" : "to do"}</span> Link your own Telegram: <Link href="/account">Account</Link> → Telegram, then send the code to the bot.</li>
              <li><span className={`badge ${d.chats.some((c) => c.listening) ? "ok" : "med"}`}>{d.chats.some((c) => c.listening) ? "done" : "to do"}</span> Add the bot to the drivers’ group yourself. It tells the group that messages are saved, and then only listens. It leaves groups other people add it to.</li>
            </ul>
            {token && <p className="small mt">{d.n.beat && !d.n.beat_old && d.n.beat === "ok" ? <span className="badge ok">the bot is running</span> : <span className="badge high">the bot isn’t answering</span>}</p>}
            {d.chats.length > 0 && <table className="mt"><thead><tr><th>Group</th><th className="num">Messages</th><th>New messages</th></tr></thead><tbody>{d.chats.map((c) => <tr key={c.id}><td>{c.title}{c.last && <div className="small faint">last {dateTime(c.last, tz)}, {c.last.getFullYear()}</div>}</td><td className="num">{num(c.n)}</td>
              <td>{c.listening ? <span className="badge ok">saving</span> : c.connected_at ? <span className="badge med">paused</span> : <span className="faint small">only the old chat</span>} {d.owner && c.connected_at && <form action={setListening.bind(null, c.id, !c.listening)} style={{ display: "inline" }}><button className="small">{c.listening ? "Pause" : "Go on"}</button></form>}</td></tr>)}</tbody></table>}
            <p className="small muted mt">Reading by AI: {ai ? <span className="badge ok">local model set up</span> : <span className="badge med">set OLLAMA_MODEL first</span>}</p></div>
        </div>
      )}
    </>
  );
}
