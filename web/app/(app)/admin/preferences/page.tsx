import Link from "next/link";
import { db } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";
import { savePreferences } from "./actions";

export const metadata = { title: "Company Preferences" };

const TIMEZONES = [
  { v: "America/Chicago", l: "Central (America/Chicago)" },
  { v: "America/New_York", l: "Eastern (America/New_York)" },
  { v: "America/Denver", l: "Mountain (America/Denver)" },
  { v: "America/Phoenix", l: "Arizona (America/Phoenix)" },
  { v: "America/Los_Angeles", l: "Pacific (America/Los_Angeles)" },
];

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

export default async function PreferencesPage(props: PageProps<"/admin/preferences">) {
  const sp = await props.searchParams;
  const rows = await db(
    (q) => q<{ key: string; value: unknown }>("select key, value from settings"),
    "settings.view",
    "settings.edit",
  );
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const str = (k: string, d: string) => (map.has(k) && map.get(k) != null ? String(map.get(k)) : d);
  const num = (k: string, d: number) => {
    const n = Number(map.get(k));
    return Number.isFinite(n) ? n : d;
  };

  return (
    <>
      <PageHeader title="Operations & Pay Preferences" showFilters={false} />
      <p className="muted" style={{ marginTop: -8 }}>
        <Link href="/admin">Admin</Link> / Preferences (no raw JSON required — saved to company settings)
      </p>
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}

      <form action={savePreferences} className="grid g2">
        <div className="panel space-y-3">
          <h2>Time &amp; Accounting</h2>
          <div className="field">
            <label htmlFor="timezone">Company time zone</label>
            <select id="timezone" name="timezone" defaultValue={str("timezone", "America/Chicago")}>
              {TIMEZONES.map((t) => (
                <option key={t.v} value={t.v}>{t.l}</option>
              ))}
            </select>
            <span className="hint">Controls top-bar clock and live operational timestamps</span>
          </div>
          <div className="field">
            <label htmlFor="pay_period_days">Pay period length (days)</label>
            <input id="pay_period_days" name="pay_period_days" type="number" min={1} max={31} defaultValue={num("pay_period_days", 7)} />
          </div>
          <div className="field">
            <label htmlFor="pay_period_start_dow">Pay week starts on</label>
            <select id="pay_period_start_dow" name="pay_period_start_dow" defaultValue={str("pay_period_start_dow", "monday")}>
              {DAYS.map((d) => (
                <option key={d} value={d}>{d[0].toUpperCase() + d.slice(1)}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="overhead_method">Overhead allocation method</label>
            <select id="overhead_method" name="overhead_method" defaultValue={str("overhead_method", "miles")}>
              <option value="miles">Proportional to miles driven</option>
              <option value="equal">Equal split per active truck</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="app_url">Public link base URL (optional)</label>
            <input id="app_url" name="app_url" type="url" placeholder="https://abn.yourdomain.com" defaultValue={str("app_url", "")} />
            <span className="hint">Used for clickable links inside notification emails</span>
          </div>
        </div>

        <div className="panel space-y-3">
          <h2>GPS, Geofence &amp; Detention Thresholds</h2>
          <div className="field">
            <label htmlFor="geofence_miles">Default stop geofence radius (miles)</label>
            <input id="geofence_miles" name="geofence_miles" type="number" step="0.05" min="0.05" max="5" defaultValue={num("geofence_miles", 0.5)} />
            <span className="hint">Used unless a specific facility pin overrides its radius</span>
          </div>
          <div className="field">
            <label htmlFor="dwell_minutes">GPS arrival hysteresis (minutes inside)</label>
            <input id="dwell_minutes" name="dwell_minutes" type="number" min={1} max={60} defaultValue={num("dwell_minutes", 3)} />
            <span className="hint">Prevents false arrivals when driving past a facility on the highway</span>
          </div>
          <div className="field">
            <label htmlFor="detention_free_hours">Free unloading/loading time (hours)</label>
            <input id="detention_free_hours" name="detention_free_hours" type="number" step="0.25" min="0.5" max="24" defaultValue={num("detention_free_hours", 2)} />
            <span className="hint">Detention watchdog warns 15 min before this free window expires</span>
          </div>
          <div className="field">
            <label htmlFor="not_moving_minutes">Standstill alert while on load (minutes)</label>
            <input id="not_moving_minutes" name="not_moving_minutes" type="number" min={10} max={240} defaultValue={num("not_moving_minutes", 45)} />
          </div>
          <div className="field">
            <label htmlFor="gps_silent_minutes">Silent GPS warning (minutes)</label>
            <input id="gps_silent_minutes" name="gps_silent_minutes" type="number" min={5} max={240} defaultValue={num("gps_silent_minutes", 30)} />
          </div>
          <div className="field" style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
            <label htmlFor="reports_hour">Scheduled reports hour (local time, 0–23)</label>
            <input id="reports_hour" name="reports_hour" type="number" min={0} max={23} defaultValue={num("reports_hour", 7)} />
            <span className="hint">Default 7 (7:00 AM company time)</span>
          </div>
          <div className="field">
            <label>Enabled scheduled reports</label>
            <div className="stack" style={{ gap: 6, marginTop: 4 }}>
              <label className="check small"><input type="checkbox" name="report_ops_daily" defaultChecked={map.get("report_off:ops_daily") !== true} /> Daily operations (loads, late stops, missing PODs)</label>
              <label className="check small"><input type="checkbox" name="report_week_money" defaultChecked={map.get("report_off:week_money") !== true} /> Weekly money (Monday revenue, driver pay, fuel)</label>
              <label className="check small"><input type="checkbox" name="report_month_close" defaultChecked={map.get("report_off:month_close") !== true} /> Monthly closing checklist (1st of month)</label>
              <label className="check small"><input type="checkbox" name="report_ifta" defaultChecked={map.get("report_off:ifta") !== true} /> Quarterly IFTA miles &amp; gallons summary</label>
              <label className="check small"><input type="checkbox" name="pod_reminders" defaultChecked={num("pod_reminders", 1) !== 0} /> Telegram POD reminders to drivers (45m after delivery + next morning, 7:00–21:00)</label>
            </div>
          </div>
        </div>

        <div className="full">
          <button className="primary">Save preferences</button>
        </div>
      </form>
    </>
  );
}
