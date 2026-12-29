import test from "node:test";
import assert from "node:assert/strict";

import {
  CHECKLIST_FORMS,
  checklistForm,
  checklistSlot,
  currentChecklistShift,
  evaluateChecklist,
  formFields,
  checklistDueForms,
  checklistReminderText,
} from "../bot/shared/checklists.js";

function fillAll(form, overrides = {}) {
  return Object.fromEntries(
    formFields(form).map((field) => [
      field.key,
      overrides[field.key] ?? (field.type === "choice" ? field.options.find((option) => !field.bad?.includes(option)) : field.type === "number" ? "10" : "ok"),
    ]),
  );
}

test("setiap form punya key unik dan foto bukti", () => {
  for (const form of CHECKLIST_FORMS) {
    const keys = formFields(form).map((field) => field.key);
    assert.equal(new Set(keys).size, keys.length, form.id);
    assert.ok(form.slots.length >= 1, form.id);
  }
});

test("shift ditentukan dari jam setempat (WITA)", () => {
  assert.equal(currentChecklistShift(new Date("2026-12-13T00:30:00Z")), "PAGI"); // 08:30 WITA
  assert.equal(currentChecklistShift(new Date("2026-12-13T08:30:00Z")), "SORE"); // 16:30 WITA
  assert.equal(currentChecklistShift(new Date("2026-12-13T16:30:00Z")), "MALAM"); // 00:30 WITA
});

test("slot harian tidak memuat shift", () => {
  assert.equal(checklistSlot(checklistForm("water-pdam"), "2026-12-13", "PAGI"), "2026-12-13");
  assert.equal(checklistSlot(checklistForm("booster-pump"), "2026-12-13", "PAGI"), "2026-12-13:PAGI");
  // 13 Des 2026 adalah hari Minggu; minggunya dimulai Senin 7 Des
  assert.equal(checklistSlot(checklistForm("generator-record"), "2026-12-13", "PAGI"), "W:2026-12-07");
  assert.equal(checklistSlot(checklistForm("generator-record"), "2026-12-07", "MALAM"), "W:2026-12-07");
});

test("evaluateChecklist menolak isian kosong dan memberi peringatan", () => {
  const form = checklistForm("water-pdam");
  assert.throws(() => evaluateChecklist(form, { pdam1: "5" }), /belum diisi/);
  const { warnings } = evaluateChecklist(form, fillAll(form, { pdam1: "90,5" }), { pdam1: 100 });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].message, /lebih kecil/);

  const booster = checklistForm("booster-pump");
  const result = evaluateChecklist(booster, fillAll(booster, { pump: "Damage" }));
  assert.deepEqual(result.warnings.map((item) => item.key), ["pump"]);
});

test("form jatuh tempo: harian di shift pagi, mingguan hanya Senin/Jumat", () => {
  const ids = (date, shift) => checklistDueForms(date, shift).map((form) => form.frequency);
  assert.ok(ids("2026-07-06", "PAGI").includes("WEEKLY")); // Senin
  assert.ok(!ids("2026-07-07", "PAGI").includes("WEEKLY")); // Selasa
  assert.ok(ids("2026-07-07", "PAGI").includes("DAILY"));
  assert.deepEqual([...new Set(ids("2026-07-07", "SORE"))], ["SHIFT"]);
});

test("teks pengingat memuat form dan penanda susulan", () => {
  const forms = checklistDueForms("2026-07-07", "SORE").slice(0, 2);
  const first = checklistReminderText({ shift: "SORE", forms, url: "https://x.test" });
  assert.match(first, /Shift Sore/);
  assert.match(first, /https:\/\/x\.test/);
  assert.match(checklistReminderText({ shift: "SORE", forms, repeat: true }), /susulan/);
});
