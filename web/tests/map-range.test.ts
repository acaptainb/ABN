import assert from "node:assert/strict";
import test from "node:test";
import { chooseBasemap, etagMatches, fileEtag, parseRange } from "../lib/map-range.ts";

test("no Range header asks for the whole file", () => {
  assert.deepEqual(parseRange(null, 1000), { kind: "full" });
  assert.deepEqual(parseRange("", 1000), { kind: "full" });
});

test("a closed byte range is returned as start and end", () => {
  assert.deepEqual(parseRange("bytes=0-16383", 100_000), { kind: "partial", start: 0, end: 16383 });
  assert.deepEqual(parseRange("bytes=100-199", 1000), { kind: "partial", start: 100, end: 199 });
});

test("an open-ended range runs to the last byte", () => {
  assert.deepEqual(parseRange("bytes=500-", 1000), { kind: "partial", start: 500, end: 999 });
});

test("a suffix range reads the tail of the file", () => {
  assert.deepEqual(parseRange("bytes=-200", 1000), { kind: "partial", start: 800, end: 999 });
});

test("an end past the file is clipped, a start past the file is 416", () => {
  assert.deepEqual(parseRange("bytes=900-5000", 1000), { kind: "partial", start: 900, end: 999 });
  assert.deepEqual(parseRange("bytes=1000-1001", 1000), { kind: "unsatisfiable" });
  assert.deepEqual(parseRange("bytes=-0", 1000), { kind: "unsatisfiable" });
});

test("a malformed Range header is ignored", () => {
  assert.deepEqual(parseRange("bytes=abc", 1000), { kind: "full" });
  assert.deepEqual(parseRange("items=0-10", 1000), { kind: "full" });
});

test("ETag is strong and If-None-Match can match it", () => {
  const tag = fileEtag(62000, 1_700_000_000_000);
  assert.equal(tag.startsWith("W/"), false);
  assert.equal(etagMatches(tag, tag), true);
  assert.equal(etagMatches(`W/${tag}`, tag), false);
  assert.equal(etagMatches('"other"', tag), false);
});

test("missing local files fall back to OpenFreeMap", () => {
  assert.equal(chooseBasemap(true), "local");
  assert.equal(chooseBasemap(false), "openfreemap");
});
