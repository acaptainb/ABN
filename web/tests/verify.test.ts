import { test } from "node:test";
import assert from "node:assert/strict";
import { verify } from "../lib/ai/verify.ts";

const rows = [[{ unit_no: "101", revenue_cents: 245000, loaded_miles: 4500, odometer: 452310, loads: 7, del_date: "2026-12-14", load_number: "DM00037" }]];

test("money in cents matches dollars, rounded or exact", () => {
  assert.equal(verify("Truck 101 earned $2,450.00 ($2.5K) this month.", rows).ok, true);
});
test("miles and odometers are never divided by 100", () => {
  assert.equal(verify("It ran 4,500 miles; odometer 452,310.", rows).ok, true);
  const r = verify("It cost $45.00 in tolls.", rows);   // 4500 miles must not verify $45
  assert.equal(r.ok, false);
  assert.deepEqual(r.unverified, ["$45.00"]);
});
test("small counts of things are checked", () => {
  assert.equal(verify("Truck 101 hauled 7 loads.", rows).ok, true);
  assert.equal(verify("Truck 101 hauled 9 loads.", rows).ok, false);
});
test("dates must be in the data (or today)", () => {
  assert.equal(verify("Delivery is on Dec 14.", rows).ok, true);
  assert.equal(verify("Delivery is on Dec 19.", rows).ok, false);
  assert.equal(verify("As of 2026-12-12 …", rows, "2026-12-12").ok, true);
});
test("load numbers and truck units must exist", () => {
  assert.equal(verify("Load DM00037 is on truck 101.", rows).ok, true);
  assert.deepEqual(verify("Load DM00099 is on truck 207.", rows).unverified.sort(), ["DM00099", "truck 207"].sort());
});
test("an invented total is flagged", () => {
  assert.equal(verify("Revenue was $3,100.00.", rows).ok, false);
});
const papers = [[{ title: "Cargo policy", page_no: 2, text: "We do not pay for spoilage of frozen food when the refrigeration unit\nwas not serviced. Effective 03/01/2026, ends March 1, 2027. Limit $100,000." }]];
test("long quotes must be word for word", () => {
  assert.equal(verify('It says "We do not pay for spoilage of frozen food when the refrigeration unit was not serviced" (page 2).', papers).ok, true);
  assert.equal(verify('It says “we do not pay for spoilage … the refrigeration unit was not serviced”.', papers).ok, true);
  assert.equal(verify('It says "We always pay for spoilage of frozen food in every case".', papers).ok, false);
  assert.equal(verify('Press "New load" to add it.', papers).ok, true);
});
test("dates as printed on papers count as data", () => {
  assert.equal(verify("It runs from Mar 1, 2026 to 2027-03-01 with a $100,000 limit.", papers).ok, true);
  assert.equal(verify("It ends on Apr 1, 2027.", papers).ok, false);
});
test("a month with its year isn't a day", () => {
  assert.equal(verify("November 2026 revenue was $2,450.00.", rows).ok, true);
  assert.equal(verify("Delivery is on November 20.", rows).ok, false);
  assert.equal(verify("Delivery is on November 20, 2026.", rows).ok, false);
});
test("a time window from the question isn't a claim, a measured one is", () => {
  const q = "Which trucks expire in the next 30 days?";
  assert.equal(verify("Truck 101 expires within the next 30 days, inside the 30-day window.", rows, undefined, q).ok, true);
  assert.equal(verify("Truck 101 is 30 days overdue.", rows, undefined, q).ok, false);
  assert.equal(verify("Truck 101 expires in the next 45 days.", rows, undefined, q).ok, false);
});
