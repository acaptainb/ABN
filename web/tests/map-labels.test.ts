import assert from "node:assert/strict";
import test from "node:test";
import { dwellLabel, positionFreshness, positionFreshnessText, truckColor } from "../lib/map-labels.ts";

test("a negative wait is shown, not turned into zero", () => {
  assert.equal(dwellLabel(-24), "−24m");
  assert.equal(dwellLabel(0), "0m");
  assert.equal(dwellLabel(9), "9m");
  assert.equal(dwellLabel(122), "2h 2m");
});

test("each truck keeps its own color", () => {
  assert.equal(truckColor("101"), truckColor("101"));
  assert.notEqual(truckColor("101"), truckColor("102"));
});

test("an old position is last seen, and a fresh one is live", () => {
  assert.equal(positionFreshness(null), "none");
  assert.equal(positionFreshness(-1), "none");
  assert.equal(positionFreshness(0), "live");
  assert.equal(positionFreshness(1.4), "live");
  assert.equal(positionFreshnessText(12), "12m ago");
  assert.equal(positionFreshness(29), "minutes");
  assert.equal(positionFreshness(30), "last_seen");
  assert.equal(positionFreshnessText(95), "last seen 1h");
});
