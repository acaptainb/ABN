import Link from "next/link";
import { notFound } from "next/navigation";
import { db, has, type Perm } from "@/lib/auth";
import { sectionByKey, secPerms } from "@/lib/admin-config";
import { PageHeader } from "@/components/PageHeader";
import { date, dateTime } from "@/lib/format";
import { loadRefOptions } from "../../lib";
import { FieldInput } from "../../Field";
import { cookies } from "next/headers";
import { saveRecord, archiveRecord, deleteRecord, forceSignOut, createLink, mergeCustomers, createCustomerPortalLink, revokeCustomerPortalLink } from "../../actions";
import { CopyLink } from "../../CopyLink";
import { CustomerEmail } from "@/components/CustomerEmail";

export default async function SectionRecord(props: PageProps<"/admin/[section]/[id]">) {
  const { section, id: rawId } = await props.params;
  const sp = await props.searchParams;
  const sec = sectionByKey(section);
  if (!sec) notFound();
  const id = decodeURIComponent(rawId);
  const isNew = id === "new";
  const pk = sec.pk ?? "id";
  const prefill: Record<string, string> = {};
  if (isNew) for (const f of sec.fields) if (typeof sp[f.name] === "string") prefill[f.name] = sp[f.name] as string;

  const d = await db(async (q, u) => {
    const options = await loadRefOptions(q, sec, isNew);
    const [row] = isNew ? [null] : await q<Record<string, unknown>>(`select * from "${sec.table}" where "${pk}" = $1`, [id]);
    if (row && sec.table === "users") {
      // never hand secrets to the page: keep only whether a password exists
      row.password_hash = row.password_hash ? "set" : null;
      delete row.totp_secret;
    }
    const history = isNew || pk !== "id" || !has(u, "settings.view", "employees.manage") ? [] : await q<{ ts: Date; action: string; user_name: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null }>(
      `select a.ts, a.action, us.name user_name, a.before, a.after from audit_log a left join users us on us.id = a.user_id
        where a.table_name = $1 and a.row_id = $2 order by a.ts desc limit 50`, [sec.table, id]);
    const sp_ = secPerms(sec);
    const mergedIntoId = sec.key === "customers" && row?.merged_into ? Number(row.merged_into) : null;
    const mergedInto = mergedIntoId
      ? (await q<{ id: number; name: string }>("select id, name from customers where id = $1", [mergedIntoId]))[0] ?? null
      : null;
    const canMerge = sec.key === "customers" && !isNew && !mergedIntoId && has(u, "dispatch.edit") && has(u, "finance.edit");
    const mergeTargets = canMerge
      ? await q<{ id: number; name: string; mc: string | null }>(
          "select id, name, mc from customers where id <> $1 and merged_into is null and active order by name limit 500",
          [id],
        )
      : [];
    const hasMailbox = sec.key === "users" && !isNew
      ? Boolean((await q<{ c: number }>("select count(*)::int c from mailboxes where active"))[0]?.c)
      : false;
    const portalLinks = sec.key === "customers" && !isNew && has(u, "finance.view")
      ? await q<{ id: number; token: string; expires_at: Date; views: number; last_seen_at: Date | null }>(
          `select id, token, expires_at, views, last_seen_at from customer_portal_links
            where customer_id = $1 and revoked_at is null and expires_at > now() order by id desc limit 5`,
          [id],
        )
      : [];
    const canPortal = sec.key === "customers" && !isNew && !mergedIntoId && has(u, "finance.edit");
    return { options, row, history, canEdit: has(u, (isNew ? sp_.create : sp_.edit) as Perm, sp_.edit as Perm), isAdmin: has(u, sp_.remove as Perm), mergedInto, canMerge, mergeTargets, hasMailbox, portalLinks, canPortal };
  }, secPerms(sec).view as Perm, secPerms(sec).edit as Perm);
  if (!isNew && !d.row) notFound();
  const flashLink = ((sec.key === "users" && sp.link) || (sec.key === "customers" && sp.portal_link))
    ? (await cookies()).get("abn_flash_link")?.value
    : undefined;
  if (isNew && (!d.canEdit || sec.canCreate === false)) notFound();

  const save = saveRecord.bind(null, sec.key, isNew ? null : id);
  const title = isNew ? `Add ${sec.singular}` : `${sec.singular[0].toUpperCase()}${sec.singular.slice(1)}: ${String(d.row![sec.fields[0].name] ?? id)}`;
  const archived = d.row && ((sec.archive === "active" && d.row.active === false) || (sec.archive === "end_date" && d.row.end_date));

  return (
    <>
      <PageHeader title={title} showFilters={false}>
        {!isNew && sec.detailLink && <Link className="btn" href={sec.detailLink(id)}>Open full page →</Link>}
      </PageHeader>
      <p className="muted" style={{ marginTop: -8 }}><Link href="/admin">Admin</Link> / <Link href={`/admin/${sec.key}`}>{sec.title}</Link></p>
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.saved && (
        <div className="success" style={{ marginBottom: 12 }}>
          {sp.saved === "replaced"
            ? "Amount changed: the old record was ended and this new one started."
            : sp.saved === "merged"
              ? "Merged duplicate customer into this record. All loads, invoices, payments, and documents moved."
              : "Saved."}
        </div>
      )}
      {d.mergedInto && (
        <div className="notice" style={{ marginBottom: 12 }}>
          <b>Merged customer:</b> this duplicate was merged into{" "}
          <Link href={`/admin/customers/${d.mergedInto.id}`}><b>{d.mergedInto.name}</b></Link>. Future imports and AI inbox matches resolve automatically to that customer.
        </div>
      )}
      {flashLink && (
        <div className="notice" style={{ marginBottom: 12 }}>
          <b style={{ color: "var(--text)" }}>
            {sp.portal_link
              ? "The customer’s link"
              : sp.link === "invite"
                ? "Invite link (valid 7 days)"
                : "Password reset link (valid 24 hours)"}
          </b>
          {sp.emailed
            ? <> — queued for email delivery to <b>{String(d.row?.email ?? "")}</b>, and shown here:</>
            : <> — send it to {String(d.row?.name ?? "them")} privately. {sp.portal_link ? "Whoever has it sees this customer’s loads and invoices, nothing else." : "It works once and is shown only now."}</>}
          <CopyLink url={flashLink} />
        </div>
      )}
      {sp.ended && <div className="notice" style={{ marginBottom: 12 }}>Assignment ended. <b>Is there a replacement?</b> Fill this in, or <Link href="/admin/assignments">skip</Link>.</div>}

      <div className="grid g-wide">
        <div className="panel">
          <form action={save} className="form">
            {sec.fields
              .filter((f) => !(isNew && f.editOnly) && !(isNew && f.createOnly && f.virtual))
              .map((f) => f.name === "last_sign_in" ? (
                <div key={f.name} className="field"><label>Last sign-in</label><span>{dateTime(d.row?.last_sign_in as Date | null)}</span></div>
              ) : (
                <FieldInput key={f.name} f={f} row={d.row} prefill={prefill} options={d.options[f.name]} disabled={!d.canEdit} />
              ))}
            {d.canEdit && (
              <div className="full row">
                <button className="primary">{isNew ? `Add ${sec.singular}` : "Save changes"}</button>
                <Link href={`/admin/${sec.key}`} className="btn">Cancel</Link>
              </div>
            )}
          </form>
          {!isNew && d.canEdit && (
            <div className="row mt" style={{ borderTop: "1px solid var(--line)", paddingTop: 14 }}>
              {sec.archive && (
                <form action={archiveRecord.bind(null, sec.key, id)}>
                  <button>{sec.archive === "active" ? (archived ? "Reactivate" : "Archive") : archived ? "Already ended" : "End today"}</button>
                </form>
              )}
              {sec.key === "users" && <>
                <form action={createLink.bind(null, id, d.row?.password_hash ? "reset" : "invite", false)}><button>{d.row?.password_hash ? "Create reset link" : "Create invite link"}</button></form>
                <form action={createLink.bind(null, id, d.row?.password_hash ? "reset" : "invite", true)}>
                  <button
                    className="primary"
                    disabled={!d.hasMailbox || !d.row?.email}
                    title={!d.row?.email ? "Add an email address to this user first" : !d.hasMailbox ? "Turn on a Gmail mailbox in Admin -> Email first" : "Create link and queue email"}
                  >
                    {d.row?.password_hash ? "Email reset link" : "Email invite link"}
                  </button>
                </form>
                <form action={forceSignOut.bind(null, id)}><button>Force sign-out</button></form>
                {Boolean(d.row?.totp_enabled) && <span className="badge ok">two-step on</span>}
              </>}
              <span className="spacer" />
              {d.isAdmin && (
                <form action={deleteRecord.bind(null, sec.key, id)}>
                  <button className="danger small" title="Only works when nothing references this record">Delete permanently</button>
                </form>
              )}
            </div>
          )}
          {d.canMerge && d.mergeTargets.length > 0 && (
            <div className="stack mt" style={{ borderTop: "1px solid var(--line)", paddingTop: 14 }}>
              <div className="small muted"><b>Duplicate customer?</b> Merge this record into the canonical company (moves all loads, invoices, payments &amp; documents):</div>
              <form action={mergeCustomers.bind(null, Number(id))} className="row">
                <select name="keep_id" defaultValue="" required aria-label="Merge into customer" style={{ flex: 1 }}>
                  <option value="" disabled>Merge into…</option>
                  {d.mergeTargets.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}{c.mc ? ` · ${c.mc}` : ""}</option>
                  ))}
                </select>
                <button className="danger small">Merge into selected</button>
              </form>
            </div>
          )}
          {sec.key === "customers" && !isNew && !d.mergedInto && (d.canPortal || d.portalLinks.length > 0) && (
            <div className="stack mt" style={{ borderTop: "1px solid var(--line)", paddingTop: 14 }}>
              <div className="panel-head"><b>The customer’s own page</b><span className="small faint">Their loads, status and invoices, without a login</span></div>
              {d.portalLinks.map((pl) => (
                <div key={pl.id} className="row small" style={{ justifyContent: "space-between" }}>
                  <span><Link href={`/customer/${pl.token}`} target="_blank">Open the page</Link> <span className="faint">works until {date(pl.expires_at)} · opened {pl.views} {pl.views === 1 ? "time" : "times"}{pl.last_seen_at ? `, last ${dateTime(pl.last_seen_at)}` : ""}</span></span>
                  {d.canPortal && <form action={revokeCustomerPortalLink.bind(null, Number(id), pl.id)}><button className="small danger">Turn off</button></form>}
                </div>))}
              {d.canPortal && <div className="row" style={{ alignItems: "flex-start" }}>
                <form action={createCustomerPortalLink.bind(null, Number(id))}><button>{d.portalLinks.length ? "Show the link" : "Create the link"}</button></form>
                <CustomerEmail kind="portal" id={Number(id)} label="Write the email" />
              </div>}
            </div>
          )}
        </div>
        {!isNew && (
          <div className="panel">
            <h2>History</h2>
            {d.history.length === 0 ? <p className="muted">No changes recorded.</p> : (
              <div className="stack mt" style={{ gap: 10 }}>
                {d.history.map((h, i) => {
                  const changed = h.after && h.before
                    ? Object.keys(h.after).filter((k) => !["updated_at", "updated_by"].includes(k) && JSON.stringify(h.after![k]) !== JSON.stringify(h.before![k]))
                    : [];
                  return (
                    <div key={i} className="small">
                      <div><b>{h.action}</b> by {h.user_name ?? "system"} <span className="faint">{dateTime(h.ts)}</span></div>
                      {changed.map((k) => (
                        <div key={k} className="muted mono">{k}: {JSON.stringify(h.before![k])} → {JSON.stringify(h.after![k])}</div>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
