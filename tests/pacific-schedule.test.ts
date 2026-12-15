import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultPacificSchedule,
  pacificPickerValue,
  pacificPublishAt,
} from "../src/lib/pacific-schedule";

test("publishing at 5 AM uses the Pacific offset for the selected date", () => {
  assert.equal(pacificPublishAt("2027-01-10T05:00"), "2027-01-10T05:00:00-08:00");
  assert.equal(pacificPublishAt("2027-07-10T05:00"), "2027-07-10T05:00:00-07:00");
  const evening = pacificPublishAt("2027-07-10T21:00");
  assert.equal(evening, "2027-07-10T21:00:00-07:00");
  assert.equal(new Date(evening!).toISOString(), "2027-07-11T04:00:00.000Z");
});

test("the picker minimum and 5 AM default follow the Pacific calendar", () => {
  const now = new Date("2026-12-01T02:23:00Z");
  assert.equal(pacificPickerValue(now), "2026-11-30T18:23");
  assert.equal(defaultPacificSchedule(now), "2026-12-01T05:00");
});

test("daylight saving transitions handle missing and repeated times", () => {
  assert.equal(pacificPublishAt("2027-03-14T02:30"), undefined);
  assert.equal(pacificPublishAt("2027-03-14T03:30"), "2027-03-14T03:30:00-07:00");
  assert.equal(pacificPublishAt("2027-11-07T01:30"), "2027-11-07T01:30:00-07:00");
  assert.equal(pacificPublishAt("2027-11-07T02:30"), "2027-11-07T02:30:00-08:00");
  assert.equal(pacificPublishAt("2027-02-30T05:00"), undefined);
});
