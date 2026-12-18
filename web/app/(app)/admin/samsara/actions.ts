"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db, rethrowNext } from "@/lib/auth";
import { confirmableDriverSuggestions, confirmableVehicleSuggestions, type MatchState } from "@/lib/samsara";

const s = (v: FormDataEntryValue | null) => (v == null ? "" : String(v).trim());
const back = (msg: string, err = false): never =>
  redirect(`/admin/samsara?${err ? "error" : "saved"}=${encodeURIComponent(msg)}`);

function readToken(fd: FormData): string {
  const token = s(fd.get("api_token")).replace(/\s+/g, "");
  if (token.length < 20 || token.length > 400) {
    throw new Error("Paste the full Samsara API token (20 to 400 characters).");
  }
  return token;
}

function refreshSamsaraPaths() {
  revalidatePath("/admin/samsara");
  revalidatePath("/maintenance");
  revalidatePath("/map");
  revalidatePath("/trucks");
}

export async function connectSamsara(fd: FormData) {
  try {
    const token = readToken(fd);
    const label = s(fd.get("label")) || "Samsara";
    await db(async (q) => {
      const [existing] = await q<{ id: number }>(
        "select id from samsara_accounts order by active desc, id desc limit 1",
      );
      if (existing) {
        await q(
          `update samsara_accounts
              set label = $2, api_token = $3, active = true, status = 'new', last_error = null
            where id = $1`,
          [existing.id, label, token],
        );
      } else {
        await q(
          `insert into samsara_accounts (label, api_token, active, status)
           values ($1, $2, true, 'new')`,
          [label, token],
        );
      }
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message || "Could not save the Samsara token.", true);
  }
  refreshSamsaraPaths();
  back("Token saved. Checking your Samsara connection…");
}

export async function replaceSamsaraToken(accountId: number, fd: FormData) {
  try {
    const token = readToken(fd);
    await db(async (q) => {
      await q(
        `update samsara_accounts
            set api_token = $2, active = true, status = 'new', last_error = null
          where id = $1`,
        [accountId, token],
      );
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message || "Could not replace the Samsara token.", true);
  }
  refreshSamsaraPaths();
  back("New token saved. Checking your Samsara connection…");
}

export async function setSamsaraActive(accountId: number, active: boolean) {
  try {
    await db(async (q) => {
      if (active) {
        await q(
          "update samsara_accounts set active = true, status = 'new', last_error = null where id = $1",
          [accountId],
        );
      } else {
        await q("update samsara_accounts set active = false where id = $1", [accountId]);
      }
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true);
  }
  refreshSamsaraPaths();
  back(active ? "Samsara resumed. Checking connection…" : "Samsara paused. Data already in ABN is kept.");
}

export async function disconnectSamsara(accountId: number) {
  try {
    await db(async (q) => {
      await q("delete from samsara_accounts where id = $1", [accountId]);
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true);
  }
  refreshSamsaraPaths();
  back("Samsara disconnected. Positions, faults, inspections, and copied service records already in ABN were kept.");
}

export async function confirmVehicleMatch(vehicleId: number) {
  try {
    await db(async (q) => {
      const [v] = await q<{ id: number; truck_id: number | null; match: MatchState; match_reason: string | null }>(
        "select id, truck_id, match, match_reason from samsara_vehicles where id = $1 for update",
        [vehicleId],
      );
      if (!v) throw new Error("Samsara vehicle not found.");
      if (v.truck_id == null) throw new Error("Pick an ABN truck first.");
      const [taken] = await q<{ id: number; name: string | null; samsara_id: string }>(
        "select id, name, samsara_id from samsara_vehicles where truck_id = $1 and match = 'confirmed' and id <> $2 limit 1",
        [v.truck_id, vehicleId],
      );
      if (taken) {
        throw new Error(
          `That ABN truck is already matched to "${taken.name || taken.samsara_id}". Unmatch it first or choose another truck.`,
        );
      }
      await q(
        `update samsara_vehicles
            set match = 'confirmed',
                match_reason = coalesce(nullif(match_reason, ''), 'chosen by hand')
          where id = $1`,
        [vehicleId],
      );
      await q(
        `update samsara_vehicles
            set truck_id = null, match = 'none', match_reason = null
          where truck_id = $1 and id <> $2 and match = 'suggested'`,
        [v.truck_id, vehicleId],
      );
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true);
  }
  refreshSamsaraPaths();
  back("Truck match confirmed.");
}

export async function chooseVehicleTruck(vehicleId: number, fd: FormData) {
  try {
    const truckId = Number(s(fd.get("truck_id"))) || null;
    if (!truckId) throw new Error("Choose an ABN truck first.");
    await db(async (q) => {
      const [taken] = await q<{ id: number; name: string | null; samsara_id: string }>(
        "select id, name, samsara_id from samsara_vehicles where truck_id = $1 and match = 'confirmed' and id <> $2 limit 1",
        [truckId, vehicleId],
      );
      if (taken) {
        throw new Error(
          `That ABN truck is already matched to "${taken.name || taken.samsara_id}". Unmatch it first or pick another truck.`,
        );
      }
      await q(
        `update samsara_vehicles
            set truck_id = $2, match = 'confirmed', match_reason = 'chosen by hand'
          where id = $1`,
        [vehicleId, truckId],
      );
      await q(
        `update samsara_vehicles
            set truck_id = null, match = 'none', match_reason = null
          where truck_id = $1 and id <> $2 and match = 'suggested'`,
        [truckId, vehicleId],
      );
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true);
  }
  refreshSamsaraPaths();
  back("Truck match saved.");
}

export async function ignoreVehicle(vehicleId: number) {
  try {
    await db(async (q) => {
      await q(
        "update samsara_vehicles set match = 'ignored', truck_id = null, match_reason = null where id = $1",
        [vehicleId],
      );
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true);
  }
  refreshSamsaraPaths();
  back("Samsara vehicle ignored.");
}

export async function unmatchVehicle(vehicleId: number) {
  try {
    await db(async (q) => {
      await q(
        "update samsara_vehicles set match = 'none', truck_id = null, match_reason = case when match <> 'ignored' then 'unmatched by hand' end where id = $1",
        [vehicleId],
      );
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true);
  }
  refreshSamsaraPaths();
  back("Match cleared.");
}

/** Samsara vehicles that ABN doesn't know yet become ABN trucks, matched from the start. */
export async function addVehiclesAsTrucks(fd: FormData) {
  let msg = "";
  try {
    const ids = fd.getAll("vehicle").map(Number).filter(Boolean);
    const entity = Number(s(fd.get("entity_id"))) || null;
    const ownership = s(fd.get("ownership"));
    const tank = Number(s(fd.get("tank_capacity_gal")));
    const since = s(fd.get("in_service_date"));
    if (ids.length === 0) throw new Error("Tick at least one vehicle to add.");
    if (!entity) throw new Error("Choose the company these trucks belong to.");
    if (ownership !== "company" && ownership !== "owner_op") throw new Error("Choose who owns these trucks.");
    if (!(tank > 0 && tank < 1000)) throw new Error("Enter the tank size in gallons, both tanks together.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error("Enter the date these trucks started.");
    msg = await db(async (q) => {
      const rows = await q<{ id: number; name: string | null }>(
        "select id, btrim(name) as name from samsara_vehicles where id = any($1::bigint[]) and match = 'none' order by name for update",
        [ids],
      );
      const left: string[] = [];
      let added = 0;
      for (const v of rows) {
        const [truck] = await q<{ id: number }>(
          `insert into trucks (unit_no, entity_id, ownership, tank_capacity_gal, in_service_date, vin, plate, make, model, year)
           select btrim(v.name), $2, $3, $4, $5, nullif(upper(btrim(v.vin)), ''), nullif(btrim(v.plate), ''), v.make, v.model,
                  case when v.year ~ '^\\d{4}$' then v.year::int end
             from samsara_vehicles v
            where v.id = $1 and btrim(coalesce(v.name, '')) <> ''
              and not exists (select 1 from trucks t where upper(btrim(t.vin)) = upper(btrim(v.vin)) and btrim(v.vin) <> '')
           on conflict (org_id, unit_no) do nothing
           returning id`,
          [v.id, entity, ownership, tank, since],
        );
        if (!truck) {
          left.push(v.name || `vehicle ${v.id}`);
          continue;
        }
        await q(
          "update samsara_vehicles set truck_id = $2, match = 'confirmed', match_reason = 'chosen by hand' where id = $1",
          [v.id, truck.id],
        );
        added += 1;
      }
      const skipped = left.length ? ` Not added, because ABN already has that unit number or VIN: ${left.join(", ")}.` : "";
      return `Added ${added} truck${added === 1 ? "" : "s"} to ABN.${skipped}`;
    }, "fleet.edit");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true);
  }
  refreshSamsaraPaths();
  back(msg);
}

export async function confirmAllVehicleSuggestions() {
  let msg = "No suggested truck matches to confirm.";
  try {
    msg = await db(async (q) => {
      const rows = await q<{ id: number; truck_id: number | null; match: MatchState }>(
        "select id, truck_id, match from samsara_vehicles for update",
      );
      const { confirmIds, skippedConflictTruckIds } = confirmableVehicleSuggestions(rows);
      if (confirmIds.length > 0) {
        await q(
          `update samsara_vehicles
              set match = 'confirmed',
                  match_reason = coalesce(nullif(match_reason, ''), 'unit number')
            where id = any($1::bigint[])`,
          [confirmIds],
        );
      }
      if (confirmIds.length === 0 && skippedConflictTruckIds.length > 0) {
        throw new Error(
          "Every remaining suggestion has a conflict (two Samsara vehicles want the same truck). Pick each one by hand.",
        );
      }
      if (confirmIds.length === 0) return "No suggested truck matches to confirm.";
      if (skippedConflictTruckIds.length > 0) {
        return `Confirmed ${confirmIds.length} truck match${confirmIds.length === 1 ? "" : "es"}. Left ${skippedConflictTruckIds.length} conflicted truck${skippedConflictTruckIds.length === 1 ? "" : "s"} for you to choose by hand.`;
      }
      return `Confirmed ${confirmIds.length} truck match${confirmIds.length === 1 ? "" : "es"}.`;
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true);
  }
  refreshSamsaraPaths();
  back(msg);
}

export async function confirmDriverMatch(driverId: number) {
  try {
    await db(async (q) => {
      const [d] = await q<{ id: number; person_id: number | null; match: MatchState }>(
        "select id, person_id, match from samsara_drivers where id = $1 for update",
        [driverId],
      );
      if (!d) throw new Error("Samsara driver not found.");
      if (d.person_id == null) throw new Error("Pick an ABN driver first.");
      const [taken] = await q<{ id: number; name: string | null; samsara_id: string }>(
        "select id, name, samsara_id from samsara_drivers where person_id = $1 and match = 'confirmed' and id <> $2 limit 1",
        [d.person_id, driverId],
      );
      if (taken) {
        throw new Error(
          `That ABN driver is already matched to "${taken.name || taken.samsara_id}". Unmatch it first or choose another driver.`,
        );
      }
      await q(
        `update samsara_drivers
            set match = 'confirmed',
                match_reason = coalesce(nullif(match_reason, ''), 'chosen by hand')
          where id = $1`,
        [driverId],
      );
      await q(
        `update samsara_drivers
            set person_id = null, match = 'none', match_reason = null
          where person_id = $1 and id <> $2 and match = 'suggested'`,
        [d.person_id, driverId],
      );
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true);
  }
  refreshSamsaraPaths();
  back("Driver match confirmed.");
}

export async function chooseDriverPerson(driverId: number, fd: FormData) {
  try {
    const personId = Number(s(fd.get("person_id"))) || null;
    if (!personId) throw new Error("Choose an ABN driver first.");
    await db(async (q) => {
      const [taken] = await q<{ id: number; name: string | null; samsara_id: string }>(
        "select id, name, samsara_id from samsara_drivers where person_id = $1 and match = 'confirmed' and id <> $2 limit 1",
        [personId, driverId],
      );
      if (taken) {
        throw new Error(
          `That ABN driver is already matched to "${taken.name || taken.samsara_id}". Unmatch it first or pick another person.`,
        );
      }
      await q(
        `update samsara_drivers
            set person_id = $2, match = 'confirmed', match_reason = 'chosen by hand'
          where id = $1`,
        [driverId, personId],
      );
      await q(
        `update samsara_drivers
            set person_id = null, match = 'none', match_reason = null
          where person_id = $1 and id <> $2 and match = 'suggested'`,
        [personId, driverId],
      );
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true);
  }
  refreshSamsaraPaths();
  back("Driver match saved.");
}

export async function ignoreDriver(driverId: number) {
  try {
    await db(async (q) => {
      await q(
        "update samsara_drivers set match = 'ignored', person_id = null, match_reason = null where id = $1",
        [driverId],
      );
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true);
  }
  refreshSamsaraPaths();
  back("Samsara driver ignored.");
}

export async function unmatchDriver(driverId: number) {
  try {
    await db(async (q) => {
      await q(
        "update samsara_drivers set match = 'none', person_id = null, match_reason = case when match <> 'ignored' then 'unmatched by hand' end where id = $1",
        [driverId],
      );
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true);
  }
  refreshSamsaraPaths();
  back("Driver match cleared.");
}

export async function confirmAllDriverSuggestions() {
  let msg = "No suggested driver matches to confirm.";
  try {
    msg = await db(async (q) => {
      const rows = await q<{ id: number; person_id: number | null; match: MatchState }>(
        "select id, person_id, match from samsara_drivers for update",
      );
      const { confirmIds, skippedConflictPersonIds } = confirmableDriverSuggestions(rows);
      if (confirmIds.length > 0) {
        await q(
          `update samsara_drivers
              set match = 'confirmed',
                  match_reason = coalesce(nullif(match_reason, ''), 'name')
            where id = any($1::bigint[])`,
          [confirmIds],
        );
      }
      if (confirmIds.length === 0 && skippedConflictPersonIds.length > 0) {
        throw new Error(
          "Every remaining driver suggestion has a conflict (two Samsara drivers want the same person). Pick each one by hand.",
        );
      }
      if (confirmIds.length === 0) return "No suggested driver matches to confirm.";
      if (skippedConflictPersonIds.length > 0) {
        return `Confirmed ${confirmIds.length} driver match${confirmIds.length === 1 ? "" : "es"}. Left ${skippedConflictPersonIds.length} conflicted person${skippedConflictPersonIds.length === 1 ? "" : "s"} for manual choice.`;
      }
      return `Confirmed ${confirmIds.length} driver match${confirmIds.length === 1 ? "" : "es"}.`;
    }, "settings.edit", "settings.manage");
  } catch (e) {
    rethrowNext(e);
    back((e as Error).message, true);
  }
  refreshSamsaraPaths();
  back(msg);
}
