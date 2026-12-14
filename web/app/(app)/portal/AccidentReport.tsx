"use client";
import { useState, useTransition } from "react";
import { reportAccident } from "./accident-actions";

const whereAmI = () => new Promise<GeolocationPosition | null>((done) => {
  if (!navigator.geolocation) return done(null);
  navigator.geolocation.getCurrentPosition(done, () => done(null), { timeout: 5000, maximumAge: 60_000 });
});

/** Closed by default. The steps come first: safety, then the office, then the details. */
export function AccidentReport({ officePhone }: { officePhone: string | null }) {
  const [msg, setMsg] = useState<{ error?: string; ok?: boolean }>({});
  const [busy, start] = useTransition();
  return (
    <details className="panel">
      <summary style={{ cursor: "pointer" }}><b className="neg">I had an accident</b></summary>
      <ol className="small mt" style={{ paddingLeft: 18, lineHeight: 1.7, listStyle: "decimal" }}>
        <li>Stop and make the scene safe. If anyone is hurt, <a href="tel:911"><b>call 911</b></a> first.</li>
        <li>Call the police{officePhone ? <>, then the office: <a href={`tel:${officePhone.replace(/[^\d+]/g, "")}`}><b>{officePhone}</b></a></> : ", then the office"}.</li>
        <li>Take photos: all vehicles, plates, damage, the road, the other driver&apos;s license and insurance.</li>
        <li>Get names and phone numbers of witnesses. Don&apos;t discuss who was at fault.</li>
        <li>Stay available: you may need a test within 2 hours.</li>
      </ol>
      {msg.ok ? <div className="success mt" role="status">The office has been told. Keep your phone on.</div> : (
        <form className="stack mt" onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          start(async () => {
            const at = await whereAmI();
            try {
              setMsg(await reportAccident(String(fd.get("what")), fd.get("hurt") === "on", fd.get("tow") === "on", String(fd.get("place")), at?.coords.latitude ?? null, at?.coords.longitude ?? null));
            } catch {
              setMsg({ error: "Not sent: no connection. Call the office." });      // never queue this one silently
            }
          });
        }}>
          <div className="field"><label htmlFor="acc-what">What happened</label><textarea id="acc-what" name="what" rows={3} minLength={3} maxLength={2000} required /></div>
          <div className="field"><label htmlFor="acc-place">Where (road, mile marker, city)</label><input id="acc-place" name="place" maxLength={300} /></div>
          <label className="check"><input type="checkbox" name="hurt" /> Someone is hurt</label>
          <label className="check"><input type="checkbox" name="tow" /> A vehicle has to be towed</label>
          {msg.error && <div className="error" role="alert">{msg.error}</div>}
          <button className="primary big" disabled={busy}>{busy ? "Sending…" : "Tell the office now"}</button>
        </form>
      )}
    </details>
  );
}
