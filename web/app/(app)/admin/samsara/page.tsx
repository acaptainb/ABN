import Link from "next/link";
import { db, has } from "@/lib/auth";
import { dateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import {
  ageText,
  confirmableDriverSuggestions,
  confirmableVehicleSuggestions,
  feedLabel,
  feedOrder,
  feedSummary,
  findDriverConflicts,
  findVehicleConflicts,
  matchReasonText,
  vinLast6,
  type MatchState,
  type SamsaraAccountStatus,
  type SamsaraDriverRow,
  type SamsaraFeedStatus,
  type SamsaraVehicleRow,
} from "@/lib/samsara";
import {
  addVehiclesAsTrucks,
  chooseDriverPerson,
  chooseVehicleTruck,
  confirmAllDriverSuggestions,
  confirmAllVehicleSuggestions,
  confirmDriverMatch,
  confirmVehicleMatch,
  connectSamsara,
  disconnectSamsara,
  ignoreDriver,
  ignoreVehicle,
  replaceSamsaraToken,
  setSamsaraActive,
  unmatchDriver,
  unmatchVehicle,
} from "./actions";
import { ConfirmAction, SamsaraStatusPoller } from "./SamsaraClient";

export const metadata = { title: "Samsara" };

type AccountRow = {
  id: number;
  label: string;
  active: boolean;
  status: SamsaraAccountStatus;
  last_ok_at: Date | null;
  last_error: string | null;
  updated_at: Date | null;
};

type FeedRow = {
  id: number;
  feed: string;
  status: SamsaraFeedStatus;
  last_run_at: Date | null;
  last_ok_at: Date | null;
  last_error: string | null;
  items: number;
};

type AbnTruckRow = {
  id: number;
  unit_no: string;
  vin: string | null;
  plate: string | null;
  make: string | null;
  model: string | null;
  year: number | null;
  ownership: "company" | "owner_op";
  eld_device_id: string | null;
};

type AbnPersonRow = {
  id: number;
  full_name: string;
  role: string;
};

export default async function SamsaraAdminPage(props: PageProps<"/admin/samsara">) {
  const sp = await props.searchParams;
  const d = await db(async (q, u) => {
    const [account] = await q<AccountRow>(
      `select id, label, active, status, last_ok_at, last_error, updated_at
         from samsara_accounts
        order by active desc, id desc
        limit 1`,
    );
    const feeds = account
      ? await q<FeedRow>(
          `select id, feed, status, last_run_at, last_ok_at, last_error, items
             from samsara_feeds
            where account_id = $1`,
          [account.id],
        )
      : [];
    const vehicles = account
      ? await q<SamsaraVehicleRow>(
          `select id, samsara_id, name, vin, plate, make, model, year, truck_id, match, match_reason, last_seen_at
             from samsara_vehicles
            where account_id = $1
            order by case match when 'suggested' then 0 when 'none' then 1 when 'confirmed' then 2 else 3 end,
                     coalesce(name, samsara_id)`,
          [account.id],
        )
      : [];
    const drivers = account
      ? await q<SamsaraDriverRow>(
          `select id, samsara_id, name, active, person_id, match, match_reason, last_seen_at
             from samsara_drivers
            where account_id = $1
            order by case match when 'suggested' then 0 when 'none' then 1 when 'confirmed' then 2 else 3 end,
                     coalesce(name, samsara_id)`,
          [account.id],
        )
      : [];
    const trucks = await q<AbnTruckRow>(
      `select id, unit_no, vin, plate, make, model, year, ownership, eld_device_id
         from trucks
        where active
        order by unit_no`,
    );
    const people = await q<AbnPersonRow>(
      `select id, full_name, role
         from people
        where active
        order by full_name`,
    );
    const companies = await q<{ id: number; short_name: string }>(
      "select id, short_name from entities where active order by short_name",
    );
    const [hb] = await q<{ status: string; fresh: boolean; beat_at: Date }>(
      `select status, beat_at >= now() - interval '3 minutes' as fresh, beat_at
         from worker_heartbeats
        where worker = 'worker'
        limit 1`,
    );
    return { u, account: account ?? null, feeds, vehicles, drivers, trucks, people, companies, hb: hb ?? null };
  }, "settings.view", "settings.edit", "settings.manage");

  const canManage = has(d.u, "settings.edit", "settings.manage");
  const canAddTrucks = has(d.u, "fleet.edit");
  const { account } = d;
  const workerRunning = Boolean(d.hb?.fresh);
  const feedsSorted = [...d.feeds].sort((a, b) => feedOrder(a.feed) - feedOrder(b.feed));

  const trucksById = new Map(d.trucks.map((t) => [t.id, t]));
  const peopleById = new Map(d.people.map((p) => [p.id, p]));

  const vehicleConflicts = findVehicleConflicts(d.vehicles);
  const confirmedTruckIds = new Set(
    d.vehicles.filter((v) => v.match === "confirmed" && v.truck_id != null).map((v) => v.truck_id!),
  );
  const vehicleBatch = confirmableVehicleSuggestions(d.vehicles);

  const suggestedVehicles = d.vehicles.filter((v) => v.match === "suggested");
  const unmatchedVehicles = d.vehicles.filter((v) => v.match === "none");
  const confirmedVehicles = d.vehicles.filter((v) => v.match === "confirmed");
  const ignoredVehicles = d.vehicles.filter((v) => v.match === "ignored");
  const unmatchedAbnTrucks = d.trucks.filter((t) => !confirmedTruckIds.has(t.id));

  const driverConflicts = findDriverConflicts(d.drivers);
  const confirmedPersonIds = new Set(
    d.drivers.filter((x) => x.match === "confirmed" && x.person_id != null).map((x) => x.person_id!),
  );
  const driverBatch = confirmableDriverSuggestions(d.drivers);

  const suggestedDrivers = d.drivers.filter((x) => x.match === "suggested");
  const unmatchedDrivers = d.drivers.filter((x) => x.match === "none");
  const confirmedDrivers = d.drivers.filter((x) => x.match === "confirmed");
  const ignoredDrivers = d.drivers.filter((x) => x.match === "ignored");
  const unmatchedAbnPeople = d.people.filter((p) => !confirmedPersonIds.has(p.id));

  const watching = Boolean(
    account && account.active && (account.status === "new" || feedsSorted.some((f) => f.status === "new")),
  );
  const initialSignature = JSON.stringify({
    s: account?.status ?? null,
    a: account?.active ?? null,
    e: account?.last_error ?? null,
    f: feedsSorted.map((f) => `${f.feed}:${f.status}:${f.items}`),
  });

  const statusBadge = !account
    ? { cls: "", text: "Not connected" }
    : !account.active
      ? { cls: "", text: "Paused" }
      : account.status === "ok"
        ? { cls: "ok", text: "Connected" }
        : account.status === "refused"
          ? { cls: "high", text: "Token refused" }
          : account.status === "error"
            ? { cls: "high", text: "Connection problem" }
            : { cls: "info", text: "Checking…" };

  return (
    <>
      <PageHeader title="Samsara" showFilters={false}>
        <Link className="btn" href="/maintenance">Maintenance</Link>
        <Link className="btn" href="/map">Live map</Link>
      </PageHeader>
      <p className="muted" style={{ marginTop: -8, marginBottom: 14 }}>
        <Link href="/admin">Admin</Link> / Connect Samsara once so ABN can read truck positions, odometer, faults, inspections, and maintenance. ABN only reads and never changes anything in Samsara.
      </p>

      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>{String(sp.saved)}</div>}
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}

      {!account ? (
        <div className="grid g2">
          <div className="panel">
            <h2>How to create a read-only Samsara token</h2>
            <ol className="small muted stack" style={{ paddingLeft: 18, marginTop: 10, gap: 6, listStyle: "decimal" }}>
              <li>Sign in to Samsara and go to <b>Settings → API Tokens → Add an API Token</b>.</li>
              <li>Name the token <b>ABN</b>.</li>
              <li>
                Choose <b>Read</b> permissions only — tick:
                <div style={{ marginTop: 6 }}>
                  <b>Vehicles</b>, <b>Vehicle Statistics</b>, <b>Drivers</b>, <b>Assignments</b>, <b>DVIRs</b>, <b>Defects</b>, <b>Preventive Maintenance Schedules</b>, and <b>Work Orders</b>.
                </div>
                <div className="faint" style={{ marginTop: 4 }}>
                  Hours of Service is optional (leave unchecked if you don&apos;t use or don&apos;t have it).
                </div>
              </li>
              <li>Create the token, copy it, and paste it on the right.</li>
            </ol>
            <p className="small faint mt">
              ABN only reads and never changes anything in Samsara. Your token is stored safely in ABN and is never shown again.
            </p>
          </div>

          <div className="panel">
            <h2>Connect Samsara</h2>
            {canManage ? (
              <form action={connectSamsara} className="stack mt">
                <div className="field">
                  <label htmlFor="samsara-api-token">Samsara API token</label>
                  <input
                    id="samsara-api-token"
                    name="api_token"
                    type="password"
                    placeholder="Paste your Samsara read-only API token"
                    autoComplete="new-password"
                    minLength={20}
                    maxLength={400}
                    required
                  />
                  <span className="hint">Never shown again, never placed in a URL, and never logged.</span>
                </div>
                <div>
                  <button type="submit" className="primary">Connect</button>
                </div>
              </form>
            ) : (
              <p className="small muted mt">You can view Samsara status, but only an owner or admin with settings edit permission can connect it.</p>
            )}
          </div>
        </div>
      ) : (
        <div className="stack">
          {/* Connection status and account controls */}
          <div className="panel">
            <div className="panel-head" style={{ flexWrap: "wrap" }}>
              <div className="row" style={{ gap: 10 }}>
                <h2>{account.label}</h2>
                <span className={`badge ${statusBadge.cls}`}>{statusBadge.text}</span>
                {account.last_ok_at && (
                  <span className="small muted">Last good check {ageText(account.last_ok_at)} ({dateTime(account.last_ok_at)})</span>
                )}
              </div>
              {canManage && (
                <div className="row" style={{ gap: 8 }}>
                  {account.active ? (
                    <ConfirmAction
                      label="Pause"
                      confirmLabel="Yes, pause Samsara"
                      explanation="Pausing stops ABN from reading new data from Samsara. Everything already read (trucks, GPS history, faults, inspections, schedules) stays in ABN."
                      action={setSamsaraActive.bind(null, account.id, false)}
                    />
                  ) : (
                    <form action={setSamsaraActive.bind(null, account.id, true)}>
                      <button type="submit" className="small primary">Resume</button>
                    </form>
                  )}
                  <ConfirmAction
                    label="Disconnect"
                    confirmLabel="Yes, disconnect"
                    tone="danger"
                    explanation="Disconnecting deletes the saved Samsara token and clears the vehicle/driver link list. GPS history, faults, inspections, and service records already copied into ABN are kept."
                    action={disconnectSamsara.bind(null, account.id)}
                  />
                </div>
              )}
            </div>

            <p className="small muted" style={{ margin: 0 }}>
              ABN only reads and never changes anything in Samsara. The saved token is never shown again.
            </p>

            <SamsaraStatusPoller
              watching={watching}
              showCheckingBanner={account.active && account.status === "new"}
              workerRunning={workerRunning}
              initialSignature={initialSignature}
            />

            {!watching && account.active && !workerRunning && (
              <div className="notice mt">
                <b>The ABN worker is not running right now.</b> Live updates from Samsara are paused until the worker starts.
              </div>
            )}

            {!account.active && (
              <div className="notice mt">
                <b>Samsara is paused.</b> ABN is not reading new data right now. All history already in ABN is kept.
              </div>
            )}

            {account.active && account.status === "refused" && (
              <div className="error mt">
                <b>Samsara didn&apos;t accept this token.</b> Check that the token wasn&apos;t revoked or cut off when copied, create a new read-only token in Samsara if needed, and paste it below under <b>Replace token</b>.
                {account.last_error && <div className="small mt">Details: {account.last_error}</div>}
              </div>
            )}

            {account.active && account.status === "error" && (
              <div className="error mt">
                <b>ABN had trouble reaching Samsara.</b> Check that the ABN worker is running and has internet access, or replace the token below if it expired.
                {account.last_error && <div className="small mt">Details: {account.last_error}</div>}
              </div>
            )}

            {canManage && (
              <details className="mt">
                <summary className="small" style={{ cursor: "pointer", fontWeight: 500 }}>
                  Replace token
                </summary>
                <form
                  key={String(account.updated_at?.getTime?.() ?? account.id)}
                  action={replaceSamsaraToken.bind(null, account.id)}
                  className="row mt"
                  style={{ alignItems: "flex-end" }}
                >
                  <div className="field" style={{ flex: "1 1 280px", maxWidth: 460 }}>
                    <label htmlFor="samsara-replace-token">New Samsara API token</label>
                    <input
                      id="samsara-replace-token"
                      name="api_token"
                      type="password"
                      defaultValue=""
                      placeholder="Paste replacement read-only token"
                      autoComplete="new-password"
                      minLength={20}
                      maxLength={400}
                      required
                    />
                  </div>
                  <button type="submit" className="primary">Save new token</button>
                </form>
              </details>
            )}
          </div>

          {/* One line per kind of data */}
          <div className="panel">
            <div className="panel-head">
              <h2>What ABN is reading from Samsara</h2>
              {canManage && account.active && feedsSorted.some((f) => f.status === "no_access" || f.status === "error") ? (
                <form action={setSamsaraActive.bind(null, account.id, true)}>
                  <button type="submit" className="small">Check again</button>
                </form>
              ) : (
                <span className="small muted">{feedsSorted.length} data feeds</span>
              )}
            </div>
            {feedsSorted.length === 0 ? (
              <p className="small muted">
                {account.status === "new"
                  ? "Checking which kinds of data your Samsara plan and token allow…"
                  : account.status === "refused"
                    ? "Fix or replace the token above so ABN can check each kind of data."
                    : "No feed results yet. Once the worker checks Samsara, each kind of data appears here."}
              </p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Kind of data</th>
                      <th>Status</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {feedsSorted.map((f) => {
                      const info = feedSummary(f.status, f.last_ok_at, f.last_error, Number(f.items || 0));
                      return (
                        <tr key={f.id}>
                          <td><b>{feedLabel(f.feed)}</b></td>
                          <td><span className={`badge ${info.tone}`}>{info.badge}</span></td>
                          <td className="small muted">{info.message}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Match trucks */}
          <div className="panel">
            <div className="panel-head" style={{ flexWrap: "wrap" }}>
              <div>
                <h2>Match trucks</h2>
                <p className="small muted" style={{ margin: "2px 0 0" }}>
                  Samsara vehicles beside your ABN trucks. Same VIN is confirmed automatically; suggestions wait for one click.
                </p>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <span className="badge ok font-mono">{confirmedVehicles.length} matched</span>
                {suggestedVehicles.length > 0 && (
                  <span className="badge med font-mono">{suggestedVehicles.length} suggested</span>
                )}
                {unmatchedVehicles.length > 0 && (
                  <span className="badge font-mono">{unmatchedVehicles.length} unmatched</span>
                )}
              </div>
            </div>

            {vehicleConflicts.size > 0 && (
              <div className="error mt" style={{ marginBottom: 12 }}>
                <b>Two Samsara vehicles want the same truck:</b>{" "}
                {[...vehicleConflicts]
                  .map((tid) => `#${trucksById.get(tid)?.unit_no ?? tid}`)
                  .join(", ")}.{" "}
                Choose which one belongs on that truck, or ignore the extra vehicle.
              </div>
            )}

            {d.vehicles.length === 0 ? (
              <p className="small muted">
                No Samsara vehicles loaded yet. Once the Vehicles feed finishes, they will appear here for matching.
              </p>
            ) : (
              <div className="stack">
                {/* Suggestions needing confirmation */}
                {suggestedVehicles.length > 0 && (
                  <section>
                    <h3 style={{ marginBottom: 8 }}>Suggestions to confirm ({suggestedVehicles.length})</h3>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Samsara vehicle</th>
                            <th>Suggested ABN truck</th>
                            <th>Why</th>
                            {canManage && <th>Action</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {suggestedVehicles.map((v) => {
                            const suggestedTruck = v.truck_id ? trucksById.get(v.truck_id) : null;
                            const hasConflict = v.truck_id != null && vehicleConflicts.has(v.truck_id);
                            const alreadyConfirmed = v.truck_id != null && confirmedTruckIds.has(v.truck_id);
                            return (
                              <tr key={v.id}>
                                <td>
                                  <div><b>{v.name || v.samsara_id}</b></div>
                                  <div className="small muted mono">
                                    VIN ···{vinLast6(v.vin)}
                                    {v.plate ? ` · Plate ${v.plate}` : ""}
                                    {[v.year, v.make, v.model].filter(Boolean).length
                                      ? ` · ${[v.year, v.make, v.model].filter(Boolean).join(" ")}`
                                      : ""}
                                  </div>
                                </td>
                                <td>
                                  {suggestedTruck ? (
                                    <div>
                                      <b className="font-mono">Truck #{suggestedTruck.unit_no}</b>
                                      <div className="small muted mono">
                                        VIN ···{vinLast6(suggestedTruck.vin)}
                                        {suggestedTruck.plate ? ` · ${suggestedTruck.plate}` : ""}
                                      </div>
                                    </div>
                                  ) : (
                                    <span className="muted small">—</span>
                                  )}
                                  {hasConflict && (
                                    <div className="small neg" style={{ marginTop: 4 }}>
                                      {alreadyConfirmed
                                        ? "This ABN truck already has another confirmed Samsara vehicle."
                                        : "Two Samsara vehicles want this same ABN truck."}
                                    </div>
                                  )}
                                </td>
                                <td>
                                  <span className="badge med">{matchReasonText(v.match_reason)}</span>
                                </td>
                                {canManage && (
                                  <td>
                                    <div className="stack" style={{ gap: 6 }}>
                                      <div className="row" style={{ gap: 6 }}>
                                        {!alreadyConfirmed && (
                                          <form action={confirmVehicleMatch.bind(null, v.id)}>
                                            <button type="submit" className="small primary">Confirm</button>
                                          </form>
                                        )}
                                        <form action={ignoreVehicle.bind(null, v.id)}>
                                          <button type="submit" className="small">Ignore</button>
                                        </form>
                                      </div>
                                      <form action={chooseVehicleTruck.bind(null, v.id)} className="row" style={{ gap: 6 }}>
                                        <select
                                          name="truck_id"
                                          defaultValue={v.truck_id ?? ""}
                                          aria-label={`Choose ABN truck for ${v.name || v.samsara_id}`}
                                          style={{ minWidth: 180 }}
                                        >
                                          <option value="">Choose by hand…</option>
                                          {d.trucks.map((t) => (
                                            <option key={t.id} value={t.id}>
                                              #{t.unit_no} · ···{vinLast6(t.vin)}
                                              {confirmedTruckIds.has(t.id) ? " (already matched)" : ""}
                                            </option>
                                          ))}
                                        </select>
                                        <button type="submit" className="small">Save</button>
                                      </form>
                                    </div>
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {canManage && vehicleBatch.confirmIds.length > 0 && (
                      <div className="row mt" style={{ justifyContent: "space-between" }}>
                        <span className="small muted">
                          {vehicleBatch.skippedConflictTruckIds.length > 0
                            ? `${vehicleBatch.confirmIds.length} ready to confirm; ${vehicleBatch.skippedConflictTruckIds.length} conflicted truck(s) will stay for manual choice.`
                            : `All ${vehicleBatch.confirmIds.length} suggestions look clear.`}
                        </span>
                        <form action={confirmAllVehicleSuggestions}>
                          <button type="submit" className="primary">
                            Confirm all suggestions ({vehicleBatch.confirmIds.length})
                          </button>
                        </form>
                      </div>
                    )}
                  </section>
                )}

                {/* Samsara vehicles with no ABN truck */}
                {unmatchedVehicles.length > 0 && (
                  <section>
                    <h3 style={{ marginBottom: 8 }}>Samsara vehicles with no ABN truck ({unmatchedVehicles.length})</h3>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            {canAddTrucks && d.companies.length > 0 && <th>Add</th>}
                            <th>Samsara vehicle</th>
                            <th>Or pick an ABN truck</th>
                          </tr>
                        </thead>
                        <tbody>
                          {unmatchedVehicles.map((v) => (
                            <tr key={v.id}>
                              {canAddTrucks && d.companies.length > 0 && (
                                <td>
                                  <input
                                    type="checkbox"
                                    form="add-trucks"
                                    name="vehicle"
                                    value={v.id}
                                    defaultChecked
                                    aria-label={`Add ${v.name || v.samsara_id} to ABN`}
                                  />
                                </td>
                              )}
                              <td>
                                <div><b>{v.name || v.samsara_id}</b></div>
                                <div className="small muted mono">
                                  VIN ···{vinLast6(v.vin)}
                                  {v.plate ? ` · Plate ${v.plate}` : ""}
                                  {[v.year, v.make, v.model].filter(Boolean).length
                                    ? ` · ${[v.year, v.make, v.model].filter(Boolean).join(" ")}`
                                    : ""}
                                </div>
                              </td>
                              <td>
                                {canManage ? (
                                  <div className="row" style={{ gap: 6 }}>
                                    <form action={chooseVehicleTruck.bind(null, v.id)} className="row" style={{ gap: 6 }}>
                                      <select
                                        name="truck_id"
                                        defaultValue=""
                                        aria-label={`Choose ABN truck for ${v.name || v.samsara_id}`}
                                        style={{ minWidth: 200 }}
                                      >
                                        <option value="" disabled>Choose ABN truck…</option>
                                        {d.trucks.map((t) => (
                                          <option key={t.id} value={t.id}>
                                            #{t.unit_no} · ···{vinLast6(t.vin)} ({t.ownership === "owner_op" ? "Owner-op" : "Company"})
                                            {confirmedTruckIds.has(t.id) ? " — already matched" : ""}
                                          </option>
                                        ))}
                                      </select>
                                      <button type="submit" className="small primary">Match</button>
                                    </form>
                                    <form action={ignoreVehicle.bind(null, v.id)}>
                                      <button type="submit" className="small">Ignore</button>
                                    </form>
                                  </div>
                                ) : (
                                  <span className="small muted">No ABN truck matched</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {canAddTrucks && unmatchedVehicles.length > 0 && (
                  <section>
                    <h3 style={{ marginBottom: 4 }}>Not in ABN yet? Add them as trucks</h3>
                    {d.companies.length === 0 ? (
                      <p className="small muted" style={{ margin: 0 }}>
                        First <Link href="/admin/companies">add your company</Link>. Then you can add every truck from here in one go.
                      </p>
                    ) : (
                      <>
                        <p className="small muted" style={{ margin: "0 0 10px" }}>
                          Adds the ticked vehicles with their unit number, VIN, plate, make and year. Untick trailers and cars. If some belong to
                          another company or owner, add those separately.
                        </p>
                        <form id="add-trucks" action={addVehiclesAsTrucks} className="row" style={{ gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
                          <div className="field">
                            <label htmlFor="add-company">Company</label>
                            <select id="add-company" name="entity_id" defaultValue={d.companies.length === 1 ? d.companies[0].id : ""} required>
                              <option value="" disabled>Choose…</option>
                              {d.companies.map((c) => <option key={c.id} value={c.id}>{c.short_name}</option>)}
                            </select>
                          </div>
                          <div className="field">
                            <label htmlFor="add-ownership">Owned by</label>
                            <select id="add-ownership" name="ownership" defaultValue="" required>
                              <option value="" disabled>Choose…</option>
                              <option value="company">Company</option>
                              <option value="owner_op">Owner-operator</option>
                            </select>
                          </div>
                          <div className="field">
                            <label htmlFor="add-tank">Tank size (gal, both tanks)</label>
                            <input id="add-tank" name="tank_capacity_gal" type="number" min={1} max={999} placeholder="e.g. 240" required style={{ maxWidth: 160 }} />
                          </div>
                          <div className="field">
                            <label htmlFor="add-since">Working since</label>
                            <input id="add-since" name="in_service_date" type="date" required />
                          </div>
                          <button type="submit" className="primary">Add ticked trucks</button>
                        </form>
                      </>
                    )}
                  </section>
                )}

                {/* Confirmed matches (auto by VIN and confirmed by hand) */}
                {confirmedVehicles.length > 0 && (
                  <section>
                    <h3 style={{ marginBottom: 8 }}>Matched trucks ({confirmedVehicles.length})</h3>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Samsara vehicle</th>
                            <th>ABN truck</th>
                            <th>How it matched</th>
                            {canManage && <th />}
                          </tr>
                        </thead>
                        <tbody>
                          {confirmedVehicles.map((v) => {
                            const t = v.truck_id ? trucksById.get(v.truck_id) : null;
                            return (
                              <tr key={v.id}>
                                <td>
                                  <div><b>{v.name || v.samsara_id}</b></div>
                                  <div className="small muted mono">
                                    VIN ···{vinLast6(v.vin)}
                                    {v.plate ? ` · ${v.plate}` : ""}
                                  </div>
                                </td>
                                <td>
                                  {t ? (
                                    <div>
                                      <Link href={`/trucks/${t.id}`} className="font-mono font-semibold">
                                        Truck #{t.unit_no}
                                      </Link>
                                      <div className="small muted mono">
                                        VIN ···{vinLast6(t.vin)} · {t.ownership === "owner_op" ? "Owner-op" : "Company"}
                                      </div>
                                    </div>
                                  ) : (
                                    <span className="muted small">—</span>
                                  )}
                                </td>
                                <td>
                                  <span className="badge ok">{matchReasonText(v.match_reason)}</span>
                                </td>
                                {canManage && (
                                  <td>
                                    <div className="row" style={{ gap: 6 }}>
                                      <form action={unmatchVehicle.bind(null, v.id)}>
                                        <button type="submit" className="small">Unmatch</button>
                                      </form>
                                      <form action={ignoreVehicle.bind(null, v.id)}>
                                        <button type="submit" className="small">Ignore</button>
                                      </form>
                                    </div>
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {/* ABN trucks with no Samsara vehicle */}
                {unmatchedAbnTrucks.length > 0 && (
                  <section>
                    <h3 style={{ marginBottom: 4 }}>ABN trucks with no Samsara vehicle ({unmatchedAbnTrucks.length})</h3>
                    <p className="small muted" style={{ margin: "0 0 8px" }}>
                      That can be normal — some trucks belong to owner-operators or use another ELD (like Panda).
                    </p>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>ABN truck</th>
                            <th>Type</th>
                            <th>VIN (last 6)</th>
                            <th>Other ELD</th>
                          </tr>
                        </thead>
                        <tbody>
                          {unmatchedAbnTrucks.map((t) => (
                            <tr key={t.id}>
                              <td>
                                <Link href={`/trucks/${t.id}`} className="font-mono font-semibold">
                                  Truck #{t.unit_no}
                                </Link>
                              </td>
                              <td className="small muted">
                                {t.ownership === "owner_op" ? "Owner-operator" : "Company truck"}
                              </td>
                              <td className="mono small">{vinLast6(t.vin)}</td>
                              <td className="small muted mono">
                                {t.eld_device_id ? `Panda / ELD: ${t.eld_device_id}` : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {/* Ignored Samsara vehicles */}
                {ignoredVehicles.length > 0 && (
                  <details>
                    <summary className="small muted" style={{ cursor: "pointer" }}>
                      Ignored Samsara vehicles ({ignoredVehicles.length})
                    </summary>
                    <div className="table-wrap mt">
                      <table>
                        <tbody>
                          {ignoredVehicles.map((v) => (
                            <tr key={v.id}>
                              <td><b>{v.name || v.samsara_id}</b></td>
                              <td className="mono small muted">VIN ···{vinLast6(v.vin)}</td>
                              {canManage && (
                                <td style={{ textAlign: "right" }}>
                                  <form action={unmatchVehicle.bind(null, v.id)}>
                                    <button type="submit" className="small">Restore</button>
                                  </form>
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                )}
              </div>
            )}
          </div>

          {/* Match drivers */}
          <div className="panel">
            <div className="panel-head" style={{ flexWrap: "wrap" }}>
              <div>
                <h2>Match drivers</h2>
                <p className="small muted" style={{ margin: "2px 0 0" }}>
                  Samsara driver names beside ABN drivers. ABN only keeps the driver&apos;s name.
                </p>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <span className="badge ok font-mono">{confirmedDrivers.length} matched</span>
                {suggestedDrivers.length > 0 && (
                  <span className="badge med font-mono">{suggestedDrivers.length} suggested</span>
                )}
                {unmatchedDrivers.length > 0 && (
                  <span className="badge font-mono">{unmatchedDrivers.length} unmatched</span>
                )}
              </div>
            </div>

            {driverConflicts.size > 0 && (
              <div className="error mt" style={{ marginBottom: 12 }}>
                <b>Two Samsara drivers want the same ABN person:</b>{" "}
                {[...driverConflicts]
                  .map((pid) => peopleById.get(pid)?.full_name ?? `#${pid}`)
                  .join(", ")}.{" "}
                Choose which one belongs on that driver, or ignore the extra entry.
              </div>
            )}

            {d.drivers.length === 0 ? (
              <p className="small muted">No Samsara drivers loaded yet.</p>
            ) : (
              <div className="stack">
                {suggestedDrivers.length > 0 && (
                  <section>
                    <h3 style={{ marginBottom: 8 }}>Driver suggestions ({suggestedDrivers.length})</h3>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Samsara driver</th>
                            <th>Suggested ABN driver</th>
                            <th>Why</th>
                            {canManage && <th>Action</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {suggestedDrivers.map((sd) => {
                            const person = sd.person_id ? peopleById.get(sd.person_id) : null;
                            const hasConflict = sd.person_id != null && driverConflicts.has(sd.person_id);
                            const alreadyConfirmed = sd.person_id != null && confirmedPersonIds.has(sd.person_id);
                            return (
                              <tr key={sd.id}>
                                <td><b>{sd.name || sd.samsara_id}</b></td>
                                <td>
                                  <div>{person ? person.full_name : "—"}</div>
                                  {hasConflict && (
                                    <div className="small neg">
                                      {alreadyConfirmed
                                        ? "Already matched to another Samsara driver."
                                        : "Two Samsara drivers want this same person."}
                                    </div>
                                  )}
                                </td>
                                <td><span className="badge med">{matchReasonText(sd.match_reason)}</span></td>
                                {canManage && (
                                  <td>
                                    <div className="stack" style={{ gap: 6 }}>
                                      <div className="row" style={{ gap: 6 }}>
                                        {!alreadyConfirmed && (
                                          <form action={confirmDriverMatch.bind(null, sd.id)}>
                                            <button type="submit" className="small primary">Confirm</button>
                                          </form>
                                        )}
                                        <form action={ignoreDriver.bind(null, sd.id)}>
                                          <button type="submit" className="small">Ignore</button>
                                        </form>
                                      </div>
                                      <form action={chooseDriverPerson.bind(null, sd.id)} className="row" style={{ gap: 6 }}>
                                        <select
                                          name="person_id"
                                          defaultValue={sd.person_id ?? ""}
                                          aria-label={`Choose ABN driver for ${sd.name || sd.samsara_id}`}
                                          style={{ minWidth: 180 }}
                                        >
                                          <option value="">Choose by hand…</option>
                                          {d.people.map((p) => (
                                            <option key={p.id} value={p.id}>
                                              {p.full_name}{confirmedPersonIds.has(p.id) ? " (already matched)" : ""}
                                            </option>
                                          ))}
                                        </select>
                                        <button type="submit" className="small">Save</button>
                                      </form>
                                    </div>
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {canManage && driverBatch.confirmIds.length > 0 && (
                      <div className="row mt" style={{ justifyContent: "space-between" }}>
                        <span className="small muted">
                          {driverBatch.skippedConflictPersonIds.length > 0
                            ? `${driverBatch.confirmIds.length} ready; ${driverBatch.skippedConflictPersonIds.length} conflicted left for manual choice.`
                            : `Confirm all ${driverBatch.confirmIds.length} driver suggestions.`}
                        </span>
                        <form action={confirmAllDriverSuggestions}>
                          <button type="submit" className="primary">
                            Confirm all suggestions ({driverBatch.confirmIds.length})
                          </button>
                        </form>
                      </div>
                    )}
                  </section>
                )}

                {unmatchedDrivers.length > 0 && (
                  <section>
                    <h3 style={{ marginBottom: 8 }}>Samsara drivers with no ABN driver ({unmatchedDrivers.length})</h3>
                    <div className="table-wrap">
                      <table>
                        <tbody>
                          {unmatchedDrivers.map((sd) => (
                            <tr key={sd.id}>
                              <td><b>{sd.name || sd.samsara_id}</b></td>
                              <td>
                                {canManage ? (
                                  <div className="row" style={{ gap: 6 }}>
                                    <form action={chooseDriverPerson.bind(null, sd.id)} className="row" style={{ gap: 6 }}>
                                      <select
                                        name="person_id"
                                        defaultValue=""
                                        aria-label={`Choose ABN driver for ${sd.name || sd.samsara_id}`}
                                        style={{ minWidth: 200 }}
                                      >
                                        <option value="" disabled>Choose ABN driver…</option>
                                        {d.people.map((p) => (
                                          <option key={p.id} value={p.id}>
                                            {p.full_name}{confirmedPersonIds.has(p.id) ? " — already matched" : ""}
                                          </option>
                                        ))}
                                      </select>
                                      <button type="submit" className="small primary">Match</button>
                                    </form>
                                    <form action={ignoreDriver.bind(null, sd.id)}>
                                      <button type="submit" className="small">Ignore</button>
                                    </form>
                                  </div>
                                ) : (
                                  <span className="small muted">Not matched</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {confirmedDrivers.length > 0 && (
                  <section>
                    <h3 style={{ marginBottom: 8 }}>Matched drivers ({confirmedDrivers.length})</h3>
                    <div className="table-wrap">
                      <table>
                        <tbody>
                          {confirmedDrivers.map((sd) => {
                            const p = sd.person_id ? peopleById.get(sd.person_id) : null;
                            return (
                              <tr key={sd.id}>
                                <td><b>{sd.name || sd.samsara_id}</b></td>
                                <td>{p ? <Link href={`/people/${p.id}`}>{p.full_name}</Link> : "—"}</td>
                                <td><span className="badge ok">{matchReasonText(sd.match_reason)}</span></td>
                                {canManage && (
                                  <td>
                                    <div className="row" style={{ gap: 6 }}>
                                      <form action={unmatchDriver.bind(null, sd.id)}>
                                        <button type="submit" className="small">Unmatch</button>
                                      </form>
                                      <form action={ignoreDriver.bind(null, sd.id)}>
                                        <button type="submit" className="small">Ignore</button>
                                      </form>
                                    </div>
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {unmatchedAbnPeople.length > 0 && (
                  <details>
                    <summary className="small muted" style={{ cursor: "pointer" }}>
                      ABN drivers with no Samsara match ({unmatchedAbnPeople.length})
                    </summary>
                    <div className="row mt" style={{ gap: 6 }}>
                      {unmatchedAbnPeople.map((p) => (
                        <Link key={p.id} href={`/people/${p.id}`} className="badge">
                          {p.full_name}
                        </Link>
                      ))}
                    </div>
                  </details>
                )}

                {ignoredDrivers.length > 0 && (
                  <details>
                    <summary className="small muted" style={{ cursor: "pointer" }}>
                      Ignored Samsara drivers ({ignoredDrivers.length})
                    </summary>
                    <div className="table-wrap mt">
                      <table>
                        <tbody>
                          {ignoredDrivers.map((sd) => (
                            <tr key={sd.id}>
                              <td><b>{sd.name || sd.samsara_id}</b></td>
                              {canManage && (
                                <td style={{ textAlign: "right" }}>
                                  <form action={unmatchDriver.bind(null, sd.id)}>
                                    <button type="submit" className="small">Restore</button>
                                  </form>
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
