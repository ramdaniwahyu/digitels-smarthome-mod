/**
 * Checklist harian teknisi (pengganti Google Form) disimpan di PocketBase.
 * Jawaban divalidasi terhadap template di bot/shared/checklists.js dan setiap form wajib berfoto bukti.
 */
import {
  CHECKLIST_FORMS,
  checklistDateKey,
  checklistForm,
  checklistSlot,
  checklistWeekStart,
  currentChecklistShift,
  evaluateChecklist,
  formFields,
} from "../../bot/shared/checklists.js";

export const CHECKLIST_COLLECTION = "checklist_entries";
export const CHECKLIST_PHOTO_MAX_BYTES = 3 * 1024 * 1024;
const SHIFT_IDS = ["PAGI", "SORE", "MALAM"];

export const CHECKLIST_FIELDS = [
  ["form_id", "text"],
  ["form_title", "text"],
  ["area", "text"],
  ["date", "text"],
  ["shift", "text"],
  ["slot", "text"],
  ["recorded_by", "text"],
  ["recorded_email", "text"],
  ["answers", "text"],
  ["warnings", "text"],
  ["photo_slots", "text"],
  ["has_warning", "bool"],
  ["note", "text"],
  ["created_at", "text"],
  {
    name: "photos",
    type: "file",
    maxSelect: 12,
    maxSize: 4 * 1024 * 1024,
    mimeTypes: ["image/jpeg", "image/png", "image/webp"],
    protected: false,
  },
];

function badRequest(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function escapeFilter(value) {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function parseJson(value, fallback) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function decodePhoto(dataUrl, label) {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
  if (!match) throw badRequest(`${label}: foto bukti wajib dilampirkan (JPEG/PNG/WebP)`);
  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length) throw badRequest(`${label}: foto kosong`);
  if (buffer.length > CHECKLIST_PHOTO_MAX_BYTES) throw badRequest(`${label}: foto terlalu besar`);
  return { buffer, mimeType: match[1] };
}

export class ChecklistsBackend {
  constructor(app) {
    this.app = app;
  }

  get pb() {
    return this.app?.pb || null;
  }

  async init() {
    if (!this.pb) return false;
    await this.app.ensurePocketBaseAuth();
    await this.app.ensurePocketBaseCollection(CHECKLIST_COLLECTION, CHECKLIST_FIELDS, { listRule: "", viewRule: "" });
    return true;
  }

  collection() {
    if (!this.pb) throw badRequest("PocketBase belum dikonfigurasi", 503);
    return this.pb.collection(CHECKLIST_COLLECTION);
  }

  entryFromRecord(record) {
    const names = Array.isArray(record.photos) ? record.photos : record.photos ? [record.photos] : [];
    const urls = names.map((name) => this.app.pocketBaseFileUrl(CHECKLIST_COLLECTION, record, name));
    const slots = parseJson(record.photo_slots, {});
    return {
      id: record.id,
      form_id: record.form_id,
      form_title: record.form_title,
      area: record.area,
      date: record.date,
      shift: record.shift,
      slot: record.slot,
      recorded_by: record.recorded_by,
      answers: parseJson(record.answers, {}),
      warnings: parseJson(record.warnings, []),
      has_warning: Boolean(record.has_warning),
      note: record.note || "",
      created_at: record.created_at || record.created,
      photos: Object.entries(slots).map(([key, index]) => ({ key, url: urls[index] || "" })),
    };
  }

  /** Pembacaan meteran terakhir per form, dipakai untuk peringatan angka turun. */
  async lastReadings() {
    const readings = {};
    for (const form of CHECKLIST_FORMS) {
      const meterKeys = formFields(form).filter((field) => field.meter).map((field) => field.key);
      if (!meterKeys.length) continue;
      const page = await this.collection().getList(1, 1, {
        filter: `form_id="${escapeFilter(form.id)}"`,
        sort: "-created_at",
      });
      if (page.items[0]) readings[form.id] = parseJson(page.items[0].answers, {});
    }
    return readings;
  }

  async listByDate(date) {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) ? date : checklistDateKey();
    const week = `W:${checklistWeekStart(day)}`;
    const records = await this.collection().getFullList({
      filter: `date="${day}" || slot="${week}"`,
      sort: "-created_at",
    });
    return {
      date: day,
      shift: currentChecklistShift(),
      entries: records.map((record) => this.entryFromRecord(record)),
      last_readings: await this.lastReadings(),
    };
  }

  async listRange(from, to) {
    const valid = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
    const end = valid(to) ? to : checklistDateKey();
    const start = valid(from) ? from : end;
    if (start > end) throw badRequest("Tanggal awal harus sebelum tanggal akhir");
    const records = await this.collection().getFullList({
      filter: `date>="${start}" && date<="${end}"`,
      sort: "date,created_at",
    });
    return { from: start, to: end, entries: records.map((record) => this.entryFromRecord(record)) };
  }

  async create(input = {}, user = {}) {
    const form = checklistForm(String(input.form_id || ""));
    if (!form) throw badRequest("Form checklist tidak dikenal");
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(input.date || "")) ? input.date : checklistDateKey();
    const shift = SHIFT_IDS.includes(input.shift) ? input.shift : currentChecklistShift();
    const slot = checklistSlot(form, date, shift);

    const existing = await this.collection().getList(1, 1, {
      filter: `form_id="${escapeFilter(form.id)}" && slot="${escapeFilter(slot)}"`,
    });
    if (existing.items[0]) {
      throw badRequest(`${form.title} untuk ${{ DAILY: "hari", WEEKLY: "minggu" }[form.frequency] || "shift"} ini sudah diisi oleh ${existing.items[0].recorded_by || "teknisi lain"}`, 409);
    }

    const lastPage = await this.collection().getList(1, 1, {
      filter: `form_id="${escapeFilter(form.id)}"`,
      sort: "-created_at",
    });
    const last = parseJson(lastPage.items[0]?.answers, {});
    const { answers, warnings } = evaluateChecklist(form, input.answers, last);

    const photos = form.slots.map((slotDef) => ({
      key: slotDef.key,
      ...decodePhoto(input.photos?.[slotDef.key], slotDef.label),
    }));

    const recordedBy = String(input.recorded_by || user.sub || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!recordedBy) throw badRequest("Nama pencatat wajib diisi");

    const body = new FormData();
    const fields = {
      form_id: form.id,
      form_title: form.title,
      area: form.area,
      date,
      shift: form.frequency === "SHIFT" ? shift : "",
      slot,
      recorded_by: recordedBy,
      recorded_email: String(user.sub || ""),
      answers: JSON.stringify(answers),
      warnings: JSON.stringify(warnings),
      photo_slots: JSON.stringify(Object.fromEntries(photos.map((photo, index) => [photo.key, index]))),
      has_warning: warnings.length ? "true" : "false",
      note: String(input.note || "").replace(/\s+/g, " ").trim().slice(0, 300),
      created_at: new Date().toISOString(),
    };
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    photos.forEach((photo) => {
      const extension = photo.mimeType === "image/png" ? "png" : photo.mimeType === "image/webp" ? "webp" : "jpg";
      body.append("photos", new Blob([photo.buffer], { type: photo.mimeType }), `${form.id}-${photo.key}.${extension}`);
    });
    const record = await this.collection().create(body);
    return this.entryFromRecord(record);
  }

  async remove(id) {
    try {
      await this.collection().delete(String(id));
    } catch (error) {
      if (error?.status === 404) throw badRequest("Catatan tidak ditemukan", 404);
      throw error;
    }
    return { ok: true };
  }
}
