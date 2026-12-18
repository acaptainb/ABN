"use client";
import { useState, useTransition } from "react";
import { reportAccident } from "./accident-actions";

const whereAmI = () =>
  new Promise<GeolocationPosition | null>((done) => {
    if (!navigator.geolocation) return done(null);
    navigator.geolocation.getCurrentPosition(done, () => done(null), { timeout: 5000, maximumAge: 60_000 });
  });

/** Closed by default. The steps come first: safety, then the office, then the details. */
export function AccidentReport({ officePhone }: { officePhone: string | null }) {
  const [msg, setMsg] = useState<{ error?: string; ok?: boolean }>({});
  const [busy, start] = useTransition();
  return (
    <details className="panel">
      <summary style={{ cursor: "pointer" }}>
        <b className="neg">I had an accident</b>
      </summary>
      <ol className="small mt" style={{ paddingLeft: 18, lineHeight: 1.7, listStyle: "decimal" }}>
        <li>
          <a href="tel:911">Stop safely and secure the scene. If anyone is hurt, call 911 first.</a>
        </li>
        <li>
          {officePhone ? (
            <>
              Call the office:{" "}
              <a href={`tel:${officePhone.replace(/[^\d+]/g, "")}`}>
                <b>{officePhone}</b>
              </a>
            </>
          ) : (
            "Call the office as soon as it is safe."
          )}
        </li>
        <li>Take photos of all vehicles, license plates, and any damage.</li>
        <li>Get the other driver&apos;s license, insurance, and police report number.</li>
        <li>Keep your phone reachable: you may need a drug/alcohol test within 2 hours.</li>
      </ol>
      {msg.ok ? (
        <div className="success mt" role="status">
          Sent to safety and dispatch. Call the office if you haven&apos;t yet.
        </div>
      ) : (
        <form
          className="stack mt"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            start(async () => {
              const at = await whereAmI();
              try {
                setMsg(
                  await reportAccident(
                    String(fd.get("what")),
                    fd.get("hurt") === "on",
                    fd.get("tow") === "on",
                    String(fd.get("place")),
                    at?.coords.latitude ?? null,
                    at?.coords.longitude ?? null,
                  ),
                );
              } catch {
                setMsg({ error: "No signal — call the office so this reaches safety right away." });
              }
            });
          }}
        >
          <div className="field">
            <label htmlFor="acc-what">What happened</label>
            <textarea id="acc-what" name="what" rows={3} minLength={3} maxLength={2000} required />
          </div>
          <div className="field">
            <label htmlFor="acc-place">Where (highway / mile marker / city)</label>
            <input id="acc-place" name="place" maxLength={300} />
          </div>
          <label className="check">
            <input type="checkbox" name="hurt" /> Someone was hurt
          </label>
          <label className="check">
            <input type="checkbox" name="tow" /> A vehicle has to be towed
          </label>
          {msg.error && (
            <div className="error" role="alert">
              {msg.error}
            </div>
          )}
          <button className="primary big" disabled={busy}>
            {busy ? "Sending…" : "Send report to office"}
          </button>
        </form>
      )}
    </details>
  );
}
