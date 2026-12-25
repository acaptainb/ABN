import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { etaFromMiles, isEstimateRoute, milesBetween, parseValhalla, planLeg, riskAt, straightEstimate, valhallaRequest } from "../lib/truck-route.ts";

const sample = JSON.parse(readFileSync(new URL("./fixtures/valhalla-sample.json", import.meta.url), "utf8"));

test("a saved Valhalla answer becomes one road, in miles", () => {
  const road = parseValhalla(sample);
  assert.ok(road);
  assert.equal(road.miles, 18.4);
  assert.equal(road.seconds, 1480);
  assert.equal(isEstimateRoute(road.polyline), false);
  assert.ok(road.polyline.length > 5);
  assert.equal(parseValhalla({}), null);
});

test("the request asks for a truck, with our height, the whole length, and cargo added to the empty truck", () => {
  const body = valhallaRequest(
    [{ lat: 41.88, lon: -87.63 }, { lat: 41.5, lon: -88 }],
    40000,
  );
  assert.equal(body.costing, "truck");
  assert.equal(body.costing_options.truck.height, 4.11);
  assert.equal(body.costing_options.truck.length, 21.5);
  const tonnes = (cargo: number | null) => valhallaRequest([], cargo).costing_options.truck.weight;
  assert.equal(body.costing_options.truck.weight, 36.287);   // cargo alone never makes the truck look lighter than 80,000 lb
  assert.equal(tonnes(null), 36.287);
  assert.ok(Math.abs(tonnes(48000) - 83000 / 2204.6226218) < 0.01);
  assert.equal(body.directions_options.units, "miles");
});

test("without Valhalla the line is straight and marked an estimate", () => {
  const est = straightEstimate([
    { lat: 41.8781, lon: -87.6298 },
    { lat: 41.5, lon: -88 },
  ]);
  assert.equal(isEstimateRoute(est.polyline), true);
  const crow = milesBetween([-87.6298, 41.8781], [-88, 41.5]);
  assert.ok(Math.abs(est.miles - Math.round(crow * 1.2 * 10) / 10) < 0.05);
});

test("miles to the next stop follow the road, and a pickup is empty", () => {
  const now = new Date("2026-12-17T15:00:00Z");
  const soon = new Date(now.getTime() + 30 * 60 * 1000);
  const leg = planLeg({
    line: [[-87.63, 41.88], [-87.9, 41.7], [-88.2, 41.5]],
    here: [-87.63, 41.88],
    stop: [-88.2, 41.5],
    estimate: false,
    pickup: true,
    appt: soon.toISOString(),
    now,
  });
  assert.equal(leg.empty, true);
  assert.equal(leg.estimate, false);
  assert.ok(leg.miles > 20);
  assert.equal(leg.risk, "late");
  const onTime = riskAt(new Date(now.getTime() + 10 * 60 * 1000), new Date(now.getTime() + 3 * 60 * 60 * 1000));
  assert.equal(onTime, "ok");
  assert.ok(etaFromMiles(55, now).getTime() - now.getTime() >= 3_600_000);
});
