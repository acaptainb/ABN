"use client";
import { useState, useTransition } from "react";
import { reportAccident } from "./accident-actions";
import { pt, type PortalLang } from "./i18n";

const whereAmI = () =>
  new Promise<GeolocationPosition | null>((done) => {
    if (!navigator.geolocation) return done(null);
    navigator.geolocation.getCurrentPosition(done, () => done(null), { timeout: 5000, maximumAge: 60_000 });
  });

/** Closed by default. The steps come first: safety, then the office, then the details. */
export function AccidentReport({ officePhone, lang = "en" }: { officePhone: string | null; lang?: PortalLang }) {
  const [msg, setMsg] = useState<{ error?: string; ok?: boolean }>({});
  const [busy, start] = useTransition();
  return (
    <details className="panel">
      <summary style={{ cursor: "pointer" }}>
        <b className="neg">{pt("accidentTitle", lang)}</b>
      </summary>
      <ol className="small mt" style={{ paddingLeft: 18, lineHeight: 1.7, listStyle: "decimal" }}>
        <li>
          <a href="tel:911">{pt("accStep1", lang)}</a>
        </li>
        <li>
          {officePhone ? (
            <>
              {pt("accStep2Prefix", lang)}{" "}
              <a href={`tel:${officePhone.replace(/[^\d+]/g, "")}`}>
                <b>{officePhone}</b>
              </a>
            </>
          ) : (
            pt("accStep2NoPhone", lang)
          )}
        </li>
        <li>{pt("accStep3", lang)}</li>
        <li>{pt("accStep4", lang)}</li>
        <li>{pt("accStep5", lang)}</li>
      </ol>
      {msg.ok ? (
        <div className="success mt" role="status">
          {pt("accSent", lang)}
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
                setMsg({ error: pt("accOfflineErr", lang) }); // never queue this one silently
              }
            });
          }}
        >
          <div className="field">
            <label htmlFor="acc-what">{pt("accWhat", lang)}</label>
            <textarea id="acc-what" name="what" rows={3} minLength={3} maxLength={2000} required />
          </div>
          <div className="field">
            <label htmlFor="acc-place">{pt("accWhere", lang)}</label>
            <input id="acc-place" name="place" maxLength={300} />
          </div>
          <label className="check">
            <input type="checkbox" name="hurt" /> {pt("accHurt", lang)}
          </label>
          <label className="check">
            <input type="checkbox" name="tow" /> {pt("accTow", lang)}
          </label>
          {msg.error && (
            <div className="error" role="alert">
              {msg.error}
            </div>
          )}
          <button className="primary big" disabled={busy}>
            {busy ? pt("sending", lang) : pt("accSubmit", lang)}
          </button>
        </form>
      )}
    </details>
  );
}
