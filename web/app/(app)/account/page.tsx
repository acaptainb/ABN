import QRCode from "qrcode";
import { db } from "@/lib/auth";
import { dateTime } from "@/lib/format";
import { describeDevice } from "@/lib/session-format";
import { otpauthUrl } from "@/lib/totp";
import { PageHeader } from "@/components/PageHeader";
import { TelegramPairCard, type TelegramLinkRow } from "@/components/TelegramPairCard";
import { changePassword, confirmTwoStep, revokeDeviceSession, revokeOtherDevices, startTwoStep, stopTwoStep } from "./actions";

export const metadata = { title: "Account" };

export default async function Account(props: PageProps<"/account">) {
  const sp = await props.searchParams;
  const d = await db(async (q, u) => {
    const [t] = await q<{ totp_secret: string | null; totp_enabled: boolean }>("select * from app.my_totp()");
    const setup = !t.totp_enabled && t.totp_secret && sp.setup;
    const telegramLinks = await q<{ id: number; username: string | null; first_name: string | null; language: string; linked_at: Date; last_seen_at: Date | null }>(
      `select id, username, first_name, language, linked_at, last_seen_at from telegram_links
        where active and user_id = $1 order by linked_at desc`,
      [u.id],
    );
    const sessions = await q<{ id: number; token_jti: string; user_agent: string | null; ip: string | null; created_at: Date; last_seen_at: Date }>(
      `select id, token_jti, user_agent, ip, created_at, last_seen_at from user_sessions
        where user_id = $1 and revoked_at is null and expires_at > now()
        order by last_seen_at desc limit 20`,
      [u.id],
    );
    return { u, enabled: t.totp_enabled, secret: setup ? t.totp_secret : null, telegramLinks, sessions };
  });
  const qr = d.secret ? await QRCode.toDataURL(otpauthUrl(d.secret, d.u.email), { margin: 1, width: 200 }) : null;
  const serializedTelegram: TelegramLinkRow[] = d.telegramLinks.map((tl) => ({
    ...tl,
    linked_at: tl.linked_at.toISOString(),
    last_seen_at: tl.last_seen_at ? tl.last_seen_at.toISOString() : null,
  }));
  return (
    <>
      <PageHeader title="Your account" showFilters={false} />
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      <div className="grid g2">
        <div className="panel">
          <h2>Profile</h2>
          <dl className="kv mt"><dt>Name</dt><dd>{d.u.name}</dd><dt>Email</dt><dd>{d.u.email}</dd><dt>Company</dt><dd>{d.u.orgName}</dd><dt>Role</dt><dd>{d.u.roleName}</dd></dl>
          {d.u.perms.length === 0 && !d.u.isOwner && <p className="notice mt">Your role has no access yet. Ask the owner to set your permissions in Admin → Roles.</p>}
          <h2 className="mt">Change password</h2>
          <form action={changePassword} className="stack mt">
            <div className="field"><label htmlFor="current">Current password</label><input id="current" name="current" type="password" autoComplete="current-password" required /></div>
            <div className="field"><label htmlFor="next">New password (10+ characters)</label><input id="next" name="next" type="password" autoComplete="new-password" required /></div>
            <button className="primary">Change password</button>
          </form>
        </div>
        <div className="panel">
          <h2>Two-step sign-in {d.enabled ? <span className="badge ok">on</span> : <span className="badge warn">off</span>}</h2>
          <p className="muted small">After your password, ABN asks for a 6-digit code from an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, Authy…). Recommended for owners and anyone who sees money.</p>
          {d.enabled ? (
            <form action={stopTwoStep} className="row mt">
              <input name="code" inputMode="numeric" placeholder="current code" autoComplete="one-time-code" style={{ width: 140 }} required />
              <button className="danger">Turn off</button>
            </form>
          ) : qr ? (
            <div className="stack mt">
              <p className="small">1. In your authenticator app, add an account and scan this code:</p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qr} alt="QR code for your authenticator app" width={200} height={200} style={{ borderRadius: 8, background: "#fff", padding: 6 }} />
              <p className="small muted">Can&apos;t scan? Enter this key: <span className="mono">{d.secret!.match(/.{1,4}/g)!.join(" ")}</span></p>
              <form action={confirmTwoStep} className="row">
                <span className="small">2. Type the 6-digit code it shows:</span>
                <input name="code" inputMode="numeric" autoComplete="one-time-code" style={{ width: 120 }} required />
                <button className="primary">Turn on</button>
              </form>
            </div>
          ) : (
            <form action={startTwoStep} className="mt"><button className="primary">Set up two-step sign-in</button></form>
          )}
        </div>
      </div>
      <div style={{ marginTop: 16 }}>
        <TelegramPairCard links={serializedTelegram} />
      </div>
      <div className="panel" style={{ marginTop: 16 }}>
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <div>
            <h2>Signed-in devices</h2>
            <p className="muted small">Sessions signed into this account. Signing out a device invalidates its cookie right away.</p>
          </div>
          {d.sessions.length > 1 && (
            <form action={revokeOtherDevices}>
              <button className="btn small">Sign out all other devices</button>
            </form>
          )}
        </div>
        {d.sessions.length === 0 ? (
          <p className="muted small mt">Current browser session has no tracked device record yet (sign out and back in to track devices).</p>
        ) : (
          <table className="mt">
            <thead>
              <tr>
                <th>Device</th>
                <th>IP</th>
                <th>Signed in</th>
                <th>Last active</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {d.sessions.map((s) => {
                const isCurrent = Boolean(d.u.sessionJti && s.token_jti === d.u.sessionJti);
                return (
                  <tr key={s.id}>
                    <td>
                      <strong>{describeDevice(s.user_agent)}</strong>
                      {isCurrent && <span className="badge ok" style={{ marginLeft: 8 }}>This device</span>}
                    </td>
                    <td className="small mono">{s.ip ?? "—"}</td>
                    <td className="small muted">{dateTime(s.created_at)}</td>
                    <td className="small muted">{dateTime(s.last_seen_at)}</td>
                    <td className="num">
                      {!isCurrent && (
                        <form action={revokeDeviceSession}>
                          <input type="hidden" name="session_id" value={s.id} />
                          <button className="btn small danger">Sign out</button>
                        </form>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
