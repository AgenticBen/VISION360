import { test } from "node:test";
import assert from "node:assert/strict";
import { localDay, localDayStart } from "../server/lib/local-time.mjs";

test("staff days are Charlotte days, not UTC days", () => {
  // 9:30 PM in Charlotte on Dec 16 is already Dec 17 in UTC.
  assert.equal(localDay("2026-12-17T02:30:00Z"), "2026-12-16");
  assert.equal(localDay("2026-12-17T05:30:00Z"), "2026-12-17");
  // Summer (daylight saving): 11 PM on Jul 4 in Charlotte.
  assert.equal(localDay("2026-07-05T03:00:00Z"), "2026-07-04");
  assert.equal(localDay("not a date"), "");
});

test("a Charlotte day starts at local midnight, in winter and summer", () => {
  assert.equal(localDayStart("2026-12-16"), "2026-12-16T05:00:00.000Z");
  assert.equal(localDayStart("2026-12-16", true), "2026-12-17T05:00:00.000Z");
  assert.equal(localDayStart("2026-07-04"), "2026-07-04T04:00:00.000Z");
  assert.equal(localDayStart("junk"), null);
});
