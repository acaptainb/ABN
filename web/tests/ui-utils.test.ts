import assert from "node:assert/strict";
import test from "node:test";
import { encodePolyline6, decodePolyline6, parseRoutePolyline } from "../app/(app)/map/polyline.ts";
import { money, moneyExact, num, pct, dateTime, timeOnly, toLocalInput, mcNumber, resolveMonth } from "../lib/format.ts";
import { SECTIONS, secPerms, sectionByKey } from "../lib/admin-config.ts";
import { describeDevice } from "../lib/session-format.ts";
import { ACTIVE, PROGRESS, STATUSES, STATUS_LABEL } from "../lib/dispatch.ts";
import { CATEGORY_LABEL, DOC_TYPES, typeLabel } from "../lib/documents.ts";

test("polyline6 encodes and decodes coordinates within 1e-5 precision", () => {
  const pts: [number, number][] = [
    [-87.629798, 41.878114],
    [-96.796988, 32.776664],
    [-84.387982, 33.748995],
  ];
  const encoded = encodePolyline6(pts);
  assert.equal(typeof encoded, "string");
  assert.ok(encoded.length > 10);
  const decoded = decodePolyline6(encoded);
  assert.equal(decoded.length, pts.length);
  for (let i = 0; i < pts.length; i++) {
    assert.ok(Math.abs(decoded[i][0] - pts[i][0]) < 1e-5);
    assert.ok(Math.abs(decoded[i][1] - pts[i][1]) < 1e-5);
  }
});

test("parseRoutePolyline supports polyline6 strings and JSON arrays safely", () => {
  const pts: [number, number][] = [
    [-87.6, 41.8],
    [-88.2, 42.1],
  ];
  const fromJson = parseRoutePolyline(JSON.stringify(pts));
  assert.deepEqual(fromJson, pts);
  const fromEnc = parseRoutePolyline(encodePolyline6(pts));
  assert.equal(fromEnc.length, 2);
  assert.deepEqual(parseRoutePolyline(null), []);
  assert.deepEqual(parseRoutePolyline(""), []);
});

test("format helpers format integer cents, percents, and org timezones accurately", () => {
  assert.equal(money(245000), "$2,450");
  assert.equal(money(-12500, { sign: true }), "−$125.00");
  assert.equal(money(-125000, { sign: true }), "−$1,250");
  assert.equal(money(150000, { compact: true }), "$1.5K");
  assert.equal(moneyExact(92055), "$920.55");
  assert.equal(pct(94.26, 1), "94.3%");
  assert.equal(num(1234.5, 1), "1,234.5");

  const sample = "2026-06-15T17:30:00Z";
  assert.ok(dateTime(sample, "America/Chicago").includes("12:30 PM"));
  assert.ok(dateTime(sample, "America/New_York").includes("1:30 PM"));
  assert.equal(toLocalInput(sample, "America/Chicago"), "2026-06-15T12:30");
  assert.equal(toLocalInput(sample, "America/New_York"), "2026-06-15T13:30");
  assert.ok(timeOnly(sample, "Invalid/Zone").includes("12:30 PM"));
  assert.equal(mcNumber("MC MC-900003"), "MC 900003");
  assert.equal(mcNumber("MC-900003"), "MC 900003");
  assert.equal(mcNumber("900003"), "MC 900003");
  assert.equal(mcNumber(null), null);
  assert.equal(resolveMonth("2026-04"), "2026-04-01");
  assert.match(resolveMonth("2026-99"), /^\d{4}-\d{2}-01$/);
  assert.notEqual(resolveMonth("2026-99"), "2026-99-01");
  assert.notEqual(resolveMonth("2026-00"), "2026-00-01");
});

test("admin-config sections have unique keys, valid permissions, and expected 0024+ columns", () => {
  const keys = SECTIONS.map((s) => s.key);
  assert.equal(new Set(keys).size, keys.length);

  const trucks = sectionByKey("trucks");
  assert.ok(trucks?.fields.some((f) => f.name === "toll_transponder"));

  const people = sectionByKey("people");
  assert.equal(people?.fields.some((f) => f.name === "verified_domains"), false);

  const customers = sectionByKey("customers");
  assert.ok(customers?.fields.some((f) => f.name === "verified_domains" && f.type === "tags"));

  const recurring = sectionByKey("recurring-costs");
  assert.ok(recurring?.fields.some((f) => f.name === "target_cap_cents" && f.type === "money"));

  const facilities = sectionByKey("facilities");
  assert.ok(facilities?.fields.some((f) => f.name === "radius_mi"));

  const factoring = sectionByKey("factoring-companies");
  assert.ok(factoring?.fields.some((f) => f.name === "remit_to"));
  assert.ok(factoring?.fields.some((f) => f.name === "advance_pct"));

  for (const s of SECTIONS) {
    const perms = secPerms(s);
    assert.ok(perms.view.includes("."));
    assert.ok(perms.edit.includes("."));
  }
});

test("dispatch statuses and document types are internally consistent", () => {
  for (const st of STATUSES) {
    assert.ok(STATUS_LABEL[st]);
    assert.equal(typeof PROGRESS[st], "number");
  }
  assert.ok(ACTIVE.every((s) => STATUSES.includes(s)));
  assert.equal(typeLabel("load", "pod"), "Proof of delivery (POD)");
  assert.ok(CATEGORY_LABEL.load);
  assert.ok(DOC_TYPES.truck.length > 0);
});

test("describeDevice identifies browsers and platforms cleanly", () => {
  assert.equal(describeDevice(null), "Unknown browser");
  assert.equal(
    describeDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36"),
    "Chrome on macOS",
  );
  assert.equal(
    describeDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1"),
    "Safari on iOS",
  );
  assert.equal(
    describeDevice("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/132.0"),
    "Firefox on Windows",
  );
});
