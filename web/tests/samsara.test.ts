import assert from "node:assert/strict";
import test from "node:test";
import {
  ageText,
  buildCopyToAbnDraft,
  canCopyExternalMaintenance,
  classifyScheduleDue,
  confirmableDriverSuggestions,
  confirmableVehicleSuggestions,
  feedSummary,
  findDriverConflicts,
  findVehicleConflicts,
  guessServiceKind,
  positionSourceLabel,
  sortDefectsByUrgency,
  sortFaultsByUrgency,
  sortInspectionsByUrgency,
  sortSchedulesByUrgency,
  sortWorkOrdersByUrgency,
  vinLast6,
} from "../lib/samsara.ts";

test("vinLast6 returns uppercase last 6 characters or dash", () => {
  assert.equal(vinLast6("1FUJGLDR5HLHY1234"), "HY1234");
  assert.equal(vinLast6("  demo0622026593455 "), "593455");
  assert.equal(vinLast6("abc"), "ABC");
  assert.equal(vinLast6(null), "—");
  assert.equal(vinLast6(""), "—");
});

test("ageText formats minutes, hours, and days cleanly", () => {
  const now = new Date("2026-12-18T12:00:00Z");
  assert.equal(ageText("2026-12-18T11:59:40Z", now), "just now");
  assert.equal(ageText("2026-12-18T11:45:00Z", now), "15m ago");
  assert.equal(ageText("2026-12-18T06:00:00Z", now), "6h ago");
  assert.equal(ageText("2026-12-15T12:00:00Z", now), "3d ago");
  assert.equal(ageText(null, now), "—");
});

test("feedSummary explains no_access calmly and error with next steps", () => {
  const now = new Date("2026-12-18T12:00:00Z");
  const ok = feedSummary("ok", "2026-12-18T11:55:00Z", null, 25, now);
  assert.equal(ok.tone, "ok");
  assert.equal(ok.badge, "Working");
  assert.match(ok.message, /5m ago/);
  assert.match(ok.message, /25 read/);

  const noAccess = feedSummary("no_access", null, "403", 0, now);
  assert.equal(noAccess.tone, "info");
  assert.match(noAccess.message, /Not in your Samsara plan/);

  const err = feedSummary("error", null, "Timed out.", 0, now);
  assert.equal(err.tone, "high");
  assert.match(err.message, /Timed out\./);
});

test("vehicle matching detects conflicts and skips ambiguous suggestions on confirm all", () => {
  const vehicles = [
    { id: 1, truck_id: 101, match: "confirmed" as const },
    { id: 2, truck_id: 102, match: "suggested" as const },
    { id: 3, truck_id: 103, match: "suggested" as const },
    { id: 4, truck_id: 103, match: "suggested" as const }, // two vehicles wanting truck 103
    { id: 5, truck_id: 101, match: "suggested" as const }, // suggested for already-confirmed truck 101
    { id: 6, truck_id: null, match: "none" as const },
    { id: 7, truck_id: 104, match: "ignored" as const },
  ];
  const conflicts = findVehicleConflicts(vehicles);
  assert.deepEqual([...conflicts].sort((a, b) => a - b), [101, 103]);

  const batch = confirmableVehicleSuggestions(vehicles);
  assert.deepEqual(batch.confirmIds, [2]);
  assert.deepEqual(batch.skippedConflictTruckIds.sort((a, b) => a - b), [101, 103]);
});

test("driver matching detects conflicts and skips ambiguous suggestions on confirm all", () => {
  const drivers = [
    { id: 10, person_id: 1, match: "confirmed" as const },
    { id: 11, person_id: 2, match: "suggested" as const },
    { id: 12, person_id: 3, match: "suggested" as const },
    { id: 13, person_id: 3, match: "suggested" as const },
    { id: 14, person_id: null, match: "none" as const },
  ];
  assert.deepEqual([...findDriverConflicts(drivers)], [3]);
  const batch = confirmableDriverSuggestions(drivers);
  assert.deepEqual(batch.confirmIds, [11]);
  assert.deepEqual(batch.skippedConflictPersonIds, [3]);
});

test("faults sort stop-lamp first, then warning, then info, newest first", () => {
  const sorted = sortFaultsByUrgency([
    { id: 1, severity: "info" as const, lamps: [], last_seen_at: "2026-12-18T11:59:00Z" },
    { id: 2, severity: "warning" as const, lamps: ["warning"], last_seen_at: "2026-12-18T10:00:00Z" },
    { id: 3, severity: "warning" as const, lamps: ["stop"], last_seen_at: "2026-12-18T08:00:00Z" },
    { id: 4, severity: "stop" as const, lamps: ["stop"], last_seen_at: "2026-12-18T11:00:00Z" },
    { id: 5, severity: "warning" as const, lamps: ["check_engine"], last_seen_at: "2026-12-18T11:30:00Z" },
  ]);
  assert.deepEqual(sorted.map((x) => x.id), [4, 3, 5, 2, 1]);
});

test("inspections and defects sort unsafe/open first and newest first", () => {
  const ins = sortInspectionsByUrgency([
    { id: 1, result: "safe" as const, done_at: "2026-12-18T12:00:00Z" },
    { id: 2, result: "unsafe" as const, done_at: "2026-12-18T09:00:00Z" },
    { id: 3, result: "unsafe" as const, done_at: "2026-12-18T11:00:00Z" },
    { id: 4, result: "resolved" as const, done_at: "2026-12-18T10:00:00Z" },
  ]);
  assert.deepEqual(ins.map((x) => x.id), [3, 2, 4, 1]);

  const defs = sortDefectsByUrgency([
    { id: 1, resolved_at: "2026-12-18T11:00:00Z", reported_at: "2026-12-18T11:00:00Z" },
    { id: 2, resolved_at: null, reported_at: "2026-12-18T08:00:00Z" },
    { id: 3, resolved_at: null, reported_at: "2026-12-18T10:00:00Z" },
  ]);
  assert.deepEqual(defs.map((x) => x.id), [3, 2, 1]);
});

test("schedules classify overdue and due_soon by miles or date and sort by urgency", () => {
  const today = "2026-12-18";
  const overdueMiles = classifyScheduleDue({ due_on: "2026-12-30", due_miles: 450000 }, 450420, today);
  assert.equal(overdueMiles.status, "overdue");
  assert.equal(overdueMiles.milesLeft, -420);
  assert.match(overdueMiles.summary, /420 mi overdue/);

  const dueSoonDays = classifyScheduleDue({ due_on: "2026-12-23", due_miles: 500000 }, 480000, today);
  assert.equal(dueSoonDays.status, "due_soon");
  assert.equal(dueSoonDays.daysLeft, 5);
  assert.match(dueSoonDays.summary, /5d left/);

  const ok = classifyScheduleDue({ due_on: "2027-02-01", due_miles: 500000 }, 480000, today);
  assert.equal(ok.status, "ok");

  const base = {
    what: "schedule" as const,
    external_id: "s",
    truck_id: 1,
    status: "active",
    due_hours: null,
    opened_on: null,
    closed_on: null,
    odometer: null,
    cost_cents: null,
    shop: null,
    notes: null,
    copied_to: null,
    updated_at: null,
  };
  const sorted = sortSchedulesByUrgency(
    [
      { ...base, id: 1, title: "OK", due_on: "2027-02-01", due_miles: 500000, truck_odometer: 480000 },
      { ...base, id: 2, title: "Soon", due_on: null, due_miles: 481000, truck_odometer: 480000 },
      { ...base, id: 3, title: "Overdue", due_on: "2026-12-10", due_miles: null, truck_odometer: 480000 },
    ],
    today,
  );
  assert.deepEqual(sorted.map((x) => x.id), [3, 2, 1]);
});

test("work orders sort open first and copy-to-ABN guard allows copying only once", () => {
  const sorted = sortWorkOrdersByUrgency([
    { id: 1, closed_on: "2026-12-17", status: "completed", opened_on: "2026-12-15", updated_at: "2026-12-17T12:00:00Z" },
    { id: 2, closed_on: null, status: "open", opened_on: "2026-12-16", updated_at: "2026-12-16T12:00:00Z" },
    { id: 3, closed_on: null, status: "in_progress", opened_on: "2026-12-18", updated_at: "2026-12-18T12:00:00Z" },
  ]);
  assert.deepEqual(sorted.map((x) => x.id), [3, 2, 1]);

  const wo = {
    id: 55,
    what: "work_order" as const,
    external_id: "wo-55",
    truck_id: 4,
    unit_no: "104",
    truck_odometer: 312450,
    title: "Replace rear brake chamber",
    status: "open",
    due_on: null,
    due_miles: null,
    due_hours: null,
    opened_on: "2026-12-17",
    closed_on: null,
    odometer: 312500,
    cost_cents: 48550,
    shop: "Love's Truck Care",
    notes: "Air leak at driver rear axle",
    copied_to: null,
    updated_at: "2026-12-17T18:00:00Z",
  };
  assert.equal(canCopyExternalMaintenance(wo), true);
  assert.equal(canCopyExternalMaintenance({ ...wo, copied_to: 99 }), false);
  assert.equal(canCopyExternalMaintenance({ ...wo, truck_id: null }), false);

  const draft = buildCopyToAbnDraft(wo, "2026-12-18");
  assert.ok(draft);
  assert.equal(draft.kind, "brakes");
  assert.equal(draft.costDollars, "485.50");
  assert.equal(draft.odometer, "312500");
  assert.equal(draft.outOfService, true);
  assert.equal(draft.done, false);
  assert.equal(buildCopyToAbnDraft({ ...wo, copied_to: 12 }, "2026-12-18"), null);
  assert.equal(guessServiceKind("PM-B 30k service", "schedule"), "pm_b");
  assert.equal(positionSourceLabel("samsara"), "Samsara");
});
