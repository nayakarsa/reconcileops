import test from "node:test";
import assert from "node:assert/strict";
import { buildWibAnalyticsPeriods } from "./analytics-periods";

test("buildWibAnalyticsPeriods defaults to 1st of current month through today in WIB", () => {
  // 2026-12-27 15:00 UTC = 2026-12-27 22:00 WIB
  const res = buildWibAnalyticsPeriods(new Date("2026-12-27T15:00:00.000Z"));
  assert.equal(res.defaultPeriod, "2026-12-01..2026-12-27");
  assert.equal(res.defaultLabel, "1 – 27 Dec 2026");
  assert.equal(res.options.length, 4);
  assert.equal(res.options[0].value, "2026-12-01..2026-12-27");
  assert.equal(res.options[1].value, "2026-12-21..2026-12-27");
  assert.equal(res.options[2].value, "2026-11-28..2026-12-27");
  assert.equal(res.options[3].value, "2026-11-01..2026-11-30");
});

test("buildWibAnalyticsPeriods rolls over to next month/year on UTC+7 boundary", () => {
  // 2026-12-31 18:00 UTC = 2027-01-01 01:00 WIB
  const res = buildWibAnalyticsPeriods(new Date("2026-12-31T18:00:00.000Z"));
  assert.equal(res.defaultPeriod, "2027-01-01..2027-01-01");
  assert.equal(res.defaultLabel, "1 Jan 2027");
  assert.equal(res.options[3].value, "2026-12-01..2026-12-31");
});

test("buildWibAnalyticsPeriods deduplicates identical ranges on the 30th of a month", () => {
  // 2026-12-30 04:00 UTC = 2026-12-30 11:00 WIB -> MTD and Last 30 days both equal 2026-12-01..2026-12-30
  const res = buildWibAnalyticsPeriods(new Date("2026-12-30T04:00:00.000Z"));
  const values = res.options.map((o) => o.value);
  assert.equal(new Set(values).size, values.length);
  assert.equal(values[0], "2026-12-01..2026-12-30");
});
