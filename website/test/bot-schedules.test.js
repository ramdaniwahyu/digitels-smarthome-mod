import assert from "node:assert/strict";
import test from "node:test";

import {
  nextScheduleOccurrence,
  normalizeScheduleInput,
  parseScheduleStart,
  scheduleDueAt,
} from "../bot/shared/bot-schedules.js";

test("batas penyelesaian: akhir hari, minggu, dan bulan", () => {
  const at = "2026-03-04T01:00:00.000Z";
  assert.equal(scheduleDueAt("DAILY", at), "2026-03-04T15:59:00.000Z");
  assert.equal(scheduleDueAt("WEEKLY", at), "2026-03-08T15:59:00.000Z");
  assert.equal(scheduleDueAt("QUARTERLY", at), "2026-03-31T15:59:00.000Z");
});

test("jadwal menggunakan zona waktu Asia/Makassar", () => {
  assert.equal(
    parseScheduleStart("2026-03-05T09:30", "Asia/Makassar").toISOString(),
    "2026-03-05T01:30:00.000Z",
  );
});

test("jadwal mingguan mengikuti hari yang dipilih", () => {
  const schedule = {
    frequency: "WEEKLY",
    weekdays: [1, 3, 5],
    start_at: "2026-03-02T01:00:00.000Z",
  };
  assert.equal(
    nextScheduleOccurrence(schedule, new Date("2026-03-02T01:00:00.000Z"), "Asia/Makassar"),
    "2026-03-04T01:00:00.000Z",
  );
});

test("jadwal harian berjalan hanya pada hari-hari yang dipilih", () => {
  const schedule = {
    frequency: "DAILY",
    weekdays: [3, 5],
    start_at: "2026-03-02T01:00:00.000Z",
  };
  assert.equal(
    nextScheduleOccurrence(schedule, new Date("2026-03-02T01:00:00.000Z"), "Asia/Makassar"),
    "2026-03-04T01:00:00.000Z",
  );
});

test("tanggal bulanan yang tidak tersedia jatuh pada hari terakhir bulan", () => {
  const schedule = {
    frequency: "MONTHLY",
    day_of_month: 31,
    month_end: "last-day",
    start_at: "2026-01-31T01:00:00.000Z",
  };
  assert.equal(
    nextScheduleOccurrence(schedule, new Date("2026-02-01T00:00:00.000Z"), "Asia/Makassar"),
    "2026-02-28T01:00:00.000Z",
  );
});

test("jadwal tiga bulanan mempertahankan tanggal dan waktu lokal", () => {
  const schedule = {
    frequency: "QUARTERLY",
    day_of_month: 15,
    month_end: "last-day",
    start_at: "2026-01-15T02:00:00.000Z",
  };
  assert.equal(
    nextScheduleOccurrence(schedule, new Date("2026-01-15T02:00:00.000Z"), "Asia/Makassar"),
    "2026-04-15T02:00:00.000Z",
  );
});

test("jadwal baru wajib memiliki waktu setidaknya satu jam ke depan dan grup valid", () => {
  const now = new Date("2026-03-01T00:00:00.000Z");
  assert.throws(() => normalizeScheduleInput({
    name: "Inspeksi",
    description: "Pemeriksaan rutin",
    frequency: "DAILY",
    start_at: "2026-03-01T08:30",
    group_id: "120363@g.us",
  }, { now, timezone: "Asia/Makassar" }), /minimal satu jam/);

  const schedule = normalizeScheduleInput({
    name: "Inspeksi",
    description: "Pemeriksaan rutin",
    frequency: "WEEKLY",
    weekdays: [1, 7],
    start_at: "2026-03-01T10:00",
    group_id: "120363@g.us",
  }, { now, timezone: "Asia/Makassar" });
  assert.deepEqual(schedule.weekdays, [1, 7]);
  assert.equal(schedule.reminder_minutes, 60);

  assert.throws(() => normalizeScheduleInput({
    name: "Inspeksi",
    description: "Pemeriksaan rutin",
    frequency: "DAILY",
    start_at: "2026-03-01T10:00",
    group_id: "120363@g.us",
  }, { now, timezone: "Asia/Makassar" }), /minimal satu hari untuk jadwal harian/);

  const dailySchedule = normalizeScheduleInput({
    name: "Inspeksi harian",
    description: "Pemeriksaan rutin",
    frequency: "DAILY",
    weekdays: [2, 4, 6],
    start_at: "2026-03-01T10:00",
    group_id: "120363@g.us",
  }, { now, timezone: "Asia/Makassar" });
  assert.deepEqual(dailySchedule.weekdays, [2, 4, 6]);
});
