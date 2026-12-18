// Pure helpers for Samsara connection status, vehicle/driver matching, and maintenance urgency.
// Kept free of server-only or DB imports so unit tests run directly in Node.

export type SamsaraAccountStatus = "new" | "ok" | "error" | "refused";
export type SamsaraFeedStatus = "new" | "ok" | "error" | "no_access";
export type MatchState = "none" | "suggested" | "confirmed" | "ignored";

export type SamsaraVehicleRow = {
  id: number;
  samsara_id: string;
  name: string | null;
  vin: string | null;
  plate: string | null;
  make: string | null;
  model: string | null;
  year: string | null;
  truck_id: number | null;
  match: MatchState;
  match_reason: string | null;
  last_seen_at: string | Date | null;
};

export type SamsaraDriverRow = {
  id: number;
  samsara_id: string;
  name: string | null;
  active: boolean;
  person_id: number | null;
  match: MatchState;
  match_reason: string | null;
  last_seen_at: string | Date | null;
};

export type TruckFaultRow = {
  id: number;
  truck_id: number;
  unit_no?: string;
  code: string;
  description: string | null;
  lamps: string[];
  severity: "info" | "warning" | "stop";
  occurrences: number | null;
  first_seen_at: string | Date;
  last_seen_at: string | Date;
  cleared_at: string | Date | null;
};

export type TruckInspectionRow = {
  id: number;
  truck_id: number | null;
  unit_no?: string | null;
  trailer_name: string | null;
  person_id: number | null;
  driver_name: string | null;
  kind: "pre_trip" | "post_trip" | "mechanic" | "unspecified";
  done_at: string | Date;
  result: "safe" | "unsafe" | "resolved";
  odometer: number | null;
};

export type InspectionDefectRow = {
  id: number;
  truck_id: number | null;
  unit_no?: string | null;
  trailer_name: string | null;
  kind: string | null;
  comment: string | null;
  reported_at: string | Date;
  resolved_at: string | Date | null;
};

export type ExternalMaintRow = {
  id: number;
  what: "schedule" | "work_order";
  external_id: string;
  truck_id: number | null;
  unit_no?: string | null;
  truck_odometer?: number | null;
  title: string;
  status: string | null;
  due_on: string | null;
  due_miles: number | null;
  due_hours: number | null;
  opened_on: string | null;
  closed_on: string | null;
  odometer: number | null;
  cost_cents: number | null;
  shop: string | null;
  notes: string | null;
  copied_to: number | null;
  updated_at: string | Date | null;
};

export const FEED_INFO: Record<string, { label: string; order: number }> = {
  vehicles: { label: "Trucks (vehicles)", order: 1 },
  drivers: { label: "Drivers", order: 2 },
  assignments: { label: "Driver assignments", order: 3 },
  gps: { label: "Live GPS positions", order: 4 },
  odometer: { label: "Odometer readings", order: 5 },
  faults: { label: "Engine fault codes", order: 6 },
  dvirs: { label: "Driver inspections (DVIRs)", order: 7 },
  defects: { label: "Inspection defects", order: 8 },
  schedules: { label: "Preventive maintenance schedules", order: 9 },
  work_orders: { label: "Maintenance work orders", order: 10 },
  hos: { label: "Hours of service (optional)", order: 11 },
};

export function feedLabel(feed: string): string {
  return FEED_INFO[feed]?.label ?? feed.replace(/_/g, " ");
}

export function feedOrder(feed: string): number {
  return FEED_INFO[feed]?.order ?? 99;
}

export function feedSummary(
  status: SamsaraFeedStatus,
  lastOkAt: string | Date | null,
  lastError: string | null,
  items: number,
  now = new Date(),
): { tone: "ok" | "info" | "high" | "neutral"; badge: string; message: string } {
  if (status === "ok") {
    const age = lastOkAt ? ageText(lastOkAt, now) : "just now";
    return {
      tone: "ok",
      badge: "Working",
      message: `Last update ${age}${items > 0 ? ` · ${items.toLocaleString("en-US")} read` : ""}`,
    };
  }
  if (status === "no_access") {
    return {
      tone: "info",
      badge: "Not allowed",
      message: "Not in your Samsara plan, or the token doesn't allow it.",
    };
  }
  if (status === "error") {
    return {
      tone: "high",
      badge: "Problem",
      message: lastError
        ? `${lastError} Check your token permissions or try again shortly.`
        : "Could not read this data right now. Check your token permissions or try again shortly.",
    };
  }
  return {
    tone: "neutral",
    badge: "Checking…",
    message: "Waiting for the worker to check this feed.",
  };
}

/** Last 6 characters of a VIN (standard short identifier on fleet lists). */
export function vinLast6(vin: string | null | undefined): string {
  const clean = (vin ?? "").trim().toUpperCase();
  if (!clean) return "—";
  return clean.length <= 6 ? clean : clean.slice(-6);
}

/** Human-friendly relative age, e.g. "just now", "4m ago", "3h ago", "2d ago". */
export function ageText(ts: string | Date | null | undefined, now = new Date()): string {
  if (!ts) return "—";
  const d = typeof ts === "string" ? new Date(ts) : ts;
  const ms = now.getTime() - d.getTime();
  if (!Number.isFinite(ms)) return "—";
  if (ms < 0) return "just now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function toTimestampMs(ts: string | Date | null | undefined): number {
  if (!ts) return 0;
  const ms = (typeof ts === "string" ? new Date(ts) : ts).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

/** Plain label for gps_positions.source. */
export function positionSourceLabel(source: string | null | undefined): string {
  switch (source) {
    case "samsara":
      return "Samsara";
    case "panda":
      return "Panda ELD";
    case "traccar":
      return "Tracker";
    case "phone":
      return "Driver phone";
    case "other":
      return "Other GPS";
    default:
      return "—";
  }
}

export function matchReasonText(reason: string | null | undefined): string {
  if (!reason) return "Matched";
  switch (reason.toLowerCase()) {
    case "vin":
      return "Automatic match by VIN";
    case "unit number":
      return "Same unit number";
    case "plate":
      return "Same plate";
    case "name":
      return "Same name";
    case "chosen by hand":
      return "Chosen by hand";
    default:
      return reason;
  }
}

/**
 * Find ABN truck IDs claimed by multiple non-ignored Samsara vehicles,
 * or where a suggested vehicle points to a truck that already has another confirmed vehicle.
 */
export function findVehicleConflicts(vehicles: Pick<SamsaraVehicleRow, "id" | "truck_id" | "match">[]): Set<number> {
  const byTruck = new Map<number, { confirmed: number; suggested: number }>();
  for (const v of vehicles) {
    if (v.truck_id == null || (v.match !== "confirmed" && v.match !== "suggested")) continue;
    const entry = byTruck.get(v.truck_id) ?? { confirmed: 0, suggested: 0 };
    if (v.match === "confirmed") entry.confirmed += 1;
    else entry.suggested += 1;
    byTruck.set(v.truck_id, entry);
  }
  const conflicts = new Set<number>();
  for (const [truckId, counts] of byTruck) {
    if (counts.confirmed + counts.suggested > 1) conflicts.add(truckId);
  }
  return conflicts;
}

/**
 * Return the IDs of suggested Samsara vehicles that can be confirmed safely in a batch
 * (never violates samsara_vehicles_one_per_truck and never guesses between two suggestions for one truck).
 */
export function confirmableVehicleSuggestions(
  vehicles: Pick<SamsaraVehicleRow, "id" | "truck_id" | "match">[],
): { confirmIds: number[]; skippedConflictTruckIds: number[] } {
  const conflicts = findVehicleConflicts(vehicles);
  const confirmIds: number[] = [];
  const skipped = new Set<number>();
  for (const v of vehicles) {
    if (v.match !== "suggested" || v.truck_id == null) continue;
    if (conflicts.has(v.truck_id)) {
      skipped.add(v.truck_id);
      continue;
    }
    confirmIds.push(v.id);
  }
  return { confirmIds, skippedConflictTruckIds: [...skipped] };
}

export function findDriverConflicts(drivers: Pick<SamsaraDriverRow, "id" | "person_id" | "match">[]): Set<number> {
  const byPerson = new Map<number, { confirmed: number; suggested: number }>();
  for (const d of drivers) {
    if (d.person_id == null || (d.match !== "confirmed" && d.match !== "suggested")) continue;
    const entry = byPerson.get(d.person_id) ?? { confirmed: 0, suggested: 0 };
    if (d.match === "confirmed") entry.confirmed += 1;
    else entry.suggested += 1;
    byPerson.set(d.person_id, entry);
  }
  const conflicts = new Set<number>();
  for (const [personId, counts] of byPerson) {
    if (counts.confirmed + counts.suggested > 1) conflicts.add(personId);
  }
  return conflicts;
}

export function confirmableDriverSuggestions(
  drivers: Pick<SamsaraDriverRow, "id" | "person_id" | "match">[],
): { confirmIds: number[]; skippedConflictPersonIds: number[] } {
  const conflicts = findDriverConflicts(drivers);
  const confirmIds: number[] = [];
  const skipped = new Set<number>();
  for (const d of drivers) {
    if (d.match !== "suggested" || d.person_id == null) continue;
    if (conflicts.has(d.person_id)) {
      skipped.add(d.person_id);
      continue;
    }
    confirmIds.push(d.id);
  }
  return { confirmIds, skippedConflictPersonIds: [...skipped] };
}

export function isStopFault(f: Pick<TruckFaultRow, "severity" | "lamps">): boolean {
  return f.severity === "stop" || f.lamps.includes("stop");
}

/** Sort faults: stop-lamp first, then warning, then info; newest first within each tier. */
export function sortFaultsByUrgency<T extends Pick<TruckFaultRow, "severity" | "lamps" | "last_seen_at">>(rows: T[]): T[] {
  const rank = (f: T) => (isStopFault(f) ? 0 : f.severity === "warning" ? 1 : 2);
  return [...rows].sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    return toTimestampMs(b.last_seen_at) - toTimestampMs(a.last_seen_at);
  });
}

/** Sort inspections: unsafe first, then resolved, then safe; newest first within each tier. */
export function sortInspectionsByUrgency<T extends Pick<TruckInspectionRow, "result" | "done_at">>(rows: T[]): T[] {
  const rank = (r: T["result"]) => (r === "unsafe" ? 0 : r === "resolved" ? 1 : 2);
  return [...rows].sort((a, b) => {
    const r = rank(a.result) - rank(b.result);
    if (r !== 0) return r;
    return toTimestampMs(b.done_at) - toTimestampMs(a.done_at);
  });
}

/** Sort defects: open (unresolved) first, newest first within each tier. */
export function sortDefectsByUrgency<T extends Pick<InspectionDefectRow, "resolved_at" | "reported_at">>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const ao = a.resolved_at == null ? 0 : 1;
    const bo = b.resolved_at == null ? 0 : 1;
    if (ao !== bo) return ao - bo;
    return toTimestampMs(b.reported_at) - toTimestampMs(a.reported_at);
  });
}

export type DueStatus = "overdue" | "due_soon" | "ok" | "unknown";

export type ScheduleDueInfo = {
  status: DueStatus;
  daysLeft: number | null;
  milesLeft: number | null;
  summary: string;
};

const DUE_SOON_DAYS = 14;
const DUE_SOON_MILES = 1500;

/** Whole-day difference between YYYY-MM-DD strings (dueOn - today). */
export function diffDaysYmd(dueOn: string, todayYmd: string): number {
  const [dy, dm, dd] = dueOn.slice(0, 10).split("-").map(Number);
  const [ty, tm, td] = todayYmd.slice(0, 10).split("-").map(Number);
  const dueMs = Date.UTC(dy, dm - 1, dd);
  const todayMs = Date.UTC(ty, tm - 1, td);
  return Math.round((dueMs - todayMs) / 86_400_000);
}

/** Compute whether a Samsara preventive maintenance schedule is overdue or due soon, and how much is left. */
export function classifyScheduleDue(
  row: Pick<ExternalMaintRow, "due_on" | "due_miles">,
  truckOdometer: number | null | undefined,
  todayYmd = new Date().toISOString().slice(0, 10),
): ScheduleDueInfo {
  const daysLeft = row.due_on ? diffDaysYmd(row.due_on, todayYmd) : null;
  const milesLeft =
    row.due_miles != null && truckOdometer != null
      ? Math.round(Number(row.due_miles) - Number(truckOdometer))
      : null;

  let status: DueStatus = "unknown";
  if ((daysLeft != null && daysLeft < 0) || (milesLeft != null && milesLeft < 0)) {
    status = "overdue";
  } else if (
    (daysLeft != null && daysLeft <= DUE_SOON_DAYS) ||
    (milesLeft != null && milesLeft <= DUE_SOON_MILES)
  ) {
    status = "due_soon";
  } else if (daysLeft != null || milesLeft != null) {
    status = "ok";
  }

  const parts: string[] = [];
  if (milesLeft != null) {
    parts.push(
      milesLeft < 0
        ? `${Math.abs(milesLeft).toLocaleString("en-US")} mi overdue`
        : `${milesLeft.toLocaleString("en-US")} mi left`,
    );
  }
  if (daysLeft != null) {
    parts.push(daysLeft < 0 ? `${Math.abs(daysLeft)}d overdue` : daysLeft === 0 ? "due today" : `${daysLeft}d left`);
  }

  return {
    status,
    daysLeft,
    milesLeft,
    summary: parts.length > 0 ? parts.join(" · ") : "No target set",
  };
}

export function sortSchedulesByUrgency<T extends ExternalMaintRow>(
  rows: T[],
  todayYmd = new Date().toISOString().slice(0, 10),
): Array<T & { due: ScheduleDueInfo }> {
  const rank: Record<DueStatus, number> = { overdue: 0, due_soon: 1, ok: 2, unknown: 3 };
  return rows
    .map((r) => ({ ...r, due: classifyScheduleDue(r, r.truck_odometer, todayYmd) }))
    .sort((a, b) => {
      const dr = rank[a.due.status] - rank[b.due.status];
      if (dr !== 0) return dr;
      const aUrgency = Math.min(
        a.due.daysLeft ?? 999_999,
        a.due.milesLeft != null ? a.due.milesLeft / 100 : 999_999,
      );
      const bUrgency = Math.min(
        b.due.daysLeft ?? 999_999,
        b.due.milesLeft != null ? b.due.milesLeft / 100 : 999_999,
      );
      if (aUrgency !== bUrgency) return aUrgency - bUrgency;
      return toTimestampMs(b.updated_at) - toTimestampMs(a.updated_at);
    });
}

export function isWorkOrderOpen(row: Pick<ExternalMaintRow, "closed_on" | "status">): boolean {
  if (row.closed_on) return false;
  const st = (row.status ?? "").trim().toLowerCase();
  return !["closed", "completed", "complete", "done", "cancelled", "canceled"].includes(st);
}

export function sortWorkOrdersByUrgency<T extends Pick<ExternalMaintRow, "closed_on" | "status" | "opened_on" | "updated_at">>(
  rows: T[],
): T[] {
  return [...rows].sort((a, b) => {
    const ao = isWorkOrderOpen(a) ? 0 : 1;
    const bo = isWorkOrderOpen(b) ? 0 : 1;
    if (ao !== bo) return ao - bo;
    const aTime = Math.max(toTimestampMs(a.updated_at), a.opened_on ? toTimestampMs(`${a.opened_on}T12:00:00Z`) : 0);
    const bTime = Math.max(toTimestampMs(b.updated_at), b.opened_on ? toTimestampMs(`${b.opened_on}T12:00:00Z`) : 0);
    return bTime - aTime;
  });
}

export function canCopyExternalMaintenance(row: Pick<ExternalMaintRow, "copied_to" | "truck_id">): boolean {
  return row.copied_to == null && row.truck_id != null;
}

export type ServiceKind =
  | "oil"
  | "pm_a"
  | "pm_b"
  | "tires"
  | "brakes"
  | "dot_inspection"
  | "reefer"
  | "dpf"
  | "alignment"
  | "repair"
  | "breakdown"
  | "other";

export function guessServiceKind(title: string, what: "schedule" | "work_order"): ServiceKind {
  const t = title.toLowerCase();
  if (/\boil\b/.test(t)) return "oil";
  if (/\bpm[\s-]?a\b/.test(t)) return "pm_a";
  if (/\bpm[\s-]?b\b/.test(t)) return "pm_b";
  if (/\btire/.test(t)) return "tires";
  if (/\bbrake/.test(t)) return "brakes";
  if (/\b(dot|annual)\b/.test(t)) return "dot_inspection";
  if (/\breefer\b/.test(t)) return "reefer";
  if (/\b(dpf|def|aftertreatment|regen)\b/.test(t)) return "dpf";
  if (/\balignment\b/.test(t)) return "alignment";
  if (/\b(tow|roadside|breakdown)\b/.test(t)) return "breakdown";
  return what === "work_order" ? "repair" : "other";
}

export type CopyToAbnDraft = {
  externalId: number;
  truckId: number;
  unitNo: string;
  title: string;
  kind: ServiceKind;
  openedOn: string;
  closedOn: string;
  done: boolean;
  outOfService: boolean;
  odometer: string;
  costDollars: string;
  shopName: string;
  notes: string;
};

export function buildCopyToAbnDraft(
  row: ExternalMaintRow,
  todayYmd = new Date().toISOString().slice(0, 10),
): CopyToAbnDraft | null {
  if (!canCopyExternalMaintenance(row) || row.truck_id == null) return null;
  const openedOn = row.opened_on?.slice(0, 10) || todayYmd;
  const closedOn = row.closed_on?.slice(0, 10) || "";
  const done = Boolean(closedOn);
  const odo = row.odometer ?? row.truck_odometer ?? null;
  const notesParts = [
    row.notes?.trim() || "",
    row.shop?.trim() ? `Samsara shop: ${row.shop.trim()}` : "",
    `Copied from Samsara (${row.what === "work_order" ? "work order" : "schedule"} #${row.external_id})`,
  ].filter(Boolean);
  return {
    externalId: row.id,
    truckId: row.truck_id,
    unitNo: row.unit_no ?? String(row.truck_id),
    title: row.title,
    kind: guessServiceKind(row.title, row.what),
    openedOn,
    closedOn,
    done,
    outOfService: row.what === "work_order" && !done && isWorkOrderOpen(row),
    odometer: odo != null ? String(Math.round(Number(odo))) : "",
    costDollars: row.cost_cents != null && row.cost_cents > 0 ? (row.cost_cents / 100).toFixed(2) : "",
    shopName: row.shop?.trim() ?? "",
    notes: notesParts.join("\n"),
  };
}
