"use client";

import * as React from "react";

export function PublicForms({ slug, hiringOpen }: { slug: string; hiringOpen: boolean }) {
  const [inqState, setInqState] = React.useState<{ ok?: string; error?: string; busy?: boolean }>({});
  const [appState, setAppState] = React.useState<{ ok?: string; error?: string; busy?: boolean }>({});

  async function submitInquiry(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    setInqState({ busy: true });
    try {
      const res = await fetch("/api/site/inquiry", { method: "POST", body: fd });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setInqState({ error: data.error || "Could not send inquiry." });
        return;
      }
      form.reset();
      setInqState({ ok: "Inquiry received — dispatch will follow up shortly." });
    } catch {
      setInqState({ error: "Network error — please try again or call us." });
    }
  }

  async function submitApplication(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    setAppState({ busy: true });
    try {
      const res = await fetch("/api/site/apply", { method: "POST", body: fd });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setAppState({ error: data.error || "Could not submit application." });
        return;
      }
      form.reset();
      setAppState({ ok: "Application submitted — recruiting will contact you soon." });
    } catch {
      setAppState({ error: "Network error — please try again." });
    }
  }

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <section id="quote" className="rounded-lg border border-[#27272A] bg-[#111114] p-6">
        <h2 className="text-base font-semibold text-zinc-100">Request a Quote / Contact Dispatch</h2>
        <p className="mt-1 text-xs text-zinc-400">Brokers and shippers: share your lane, commodity, and timeline.</p>
        {inqState.ok && <div className="mt-3 rounded border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">{inqState.ok}</div>}
        {inqState.error && <div className="mt-3 rounded border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{inqState.error}</div>}
        <form onSubmit={submitInquiry} className="mt-4 space-y-3">
          <input type="hidden" name="slug" value={slug} />
          <input type="text" name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
          <div className="grid grid-cols-2 gap-3">
            <div className="field">
              <label>Inquiry type</label>
              <select name="kind" defaultValue="quote">
                <option value="quote">Freight quote</option>
                <option value="contact">General inquiry</option>
              </select>
            </div>
            <div className="field">
              <label>Your name *</label>
              <input name="name" required minLength={2} placeholder="Jane Smith" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="field">
              <label>Company / Broker</label>
              <input name="company" placeholder="ABC Logistics" />
            </div>
            <div className="field">
              <label>Lane</label>
              <input name="lane" placeholder="Chicago, IL → Dallas, TX" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="field">
              <label>Email</label>
              <input type="email" name="email" placeholder="dispatch@broker.com" />
            </div>
            <div className="field">
              <label>Phone</label>
              <input name="phone" placeholder="(555) 123-4567" />
            </div>
          </div>
          <div className="field">
            <label>Details *</label>
            <textarea name="message" rows={3} required minLength={5} placeholder="Equipment needed, pickup window, weight, temp requirements…" />
          </div>
          <button className="primary w-full justify-center" disabled={inqState.busy}>
            {inqState.busy ? "Sending…" : "Send inquiry"}
          </button>
        </form>
      </section>

      <section id="careers" className="rounded-lg border border-[#27272A] bg-[#111114] p-6">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-zinc-100">Drive With Us</h2>
          <span className={`badge ${hiringOpen ? "ok" : "warn"}`}>{hiringOpen ? "Hiring now" : "Applications closed"}</span>
        </div>
        <p className="mt-1 text-xs text-zinc-400">Company drivers, teams, and owner-operators welcome.</p>
        {!hiringOpen ? (
          <div className="mt-4 rounded border border-[#27272A] bg-[#09090B] p-4 text-xs text-zinc-400">
            We are not currently accepting online driver applications. Please reach out via the contact form for future openings.
          </div>
        ) : (
          <>
            {appState.ok && <div className="mt-3 rounded border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">{appState.ok}</div>}
            {appState.error && <div className="mt-3 rounded border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{appState.error}</div>}
            <form onSubmit={submitApplication} className="mt-4 space-y-3">
              <input type="hidden" name="slug" value={slug} />
              <input type="text" name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
              <div className="grid grid-cols-2 gap-3">
                <div className="field">
                  <label>Full name *</label>
                  <input name="full_name" required minLength={2} placeholder="Full legal name" />
                </div>
                <div className="field">
                  <label>Phone *</label>
                  <input name="phone" required minLength={7} placeholder="(555) 987-6543" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="field">
                  <label>Email</label>
                  <input type="email" name="email" placeholder="driver@example.com" />
                </div>
                <div className="field">
                  <label>Driving preference</label>
                  <select name="team_pref" defaultValue="solo">
                    <option value="solo">Company Solo</option>
                    <option value="team">Company Team</option>
                    <option value="owner_op">Owner-Operator</option>
                    <option value="either">Open to Solo or Team</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="field">
                  <label>CDL #</label>
                  <input name="cdl_number" placeholder="Optional" />
                </div>
                <div className="field">
                  <label>CDL state</label>
                  <input name="cdl_state" maxLength={2} placeholder="IL" />
                </div>
                <div className="field">
                  <label>Years CDL exp.</label>
                  <input type="number" name="years_exp" min={0} max={70} placeholder="2" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="field">
                  <label>Home city</label>
                  <input name="home_city" placeholder="Chicago" />
                </div>
                <div className="field">
                  <label>Home state</label>
                  <input name="home_state" maxLength={2} placeholder="IL" />
                </div>
              </div>
              <div className="field">
                <label>Experience / notes</label>
                <textarea name="notes" rows={2} placeholder="Reefer experience, availability, endorsements…" />
              </div>
              <button className="primary w-full justify-center" disabled={appState.busy}>
                {appState.busy ? "Submitting…" : "Submit driver application"}
              </button>
            </form>
          </>
        )}
      </section>
    </div>
  );
}
