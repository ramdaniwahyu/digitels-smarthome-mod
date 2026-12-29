/**
 * Template checklist harian (utilities, fire & life safety, environment).
 * Dipakai backend (validasi) dan website (form isian) agar daftar isian selalu sama.
 *
 * Tipe isian:
 * - choice : pilihan tetap; `bad` berisi pilihan yang dianggap bermasalah (menghasilkan peringatan)
 * - number : angka; `meter: true` berarti pembacaan meteran, peringatan jika lebih kecil dari catatan sebelumnya
 * - text   : teks bebas
 * Setiap form wajib melampirkan foto bukti sesuai `slots`.
 */

export const CHECKLIST_SHIFTS = [
  { id: "PAGI", label: "Shift Pagi", time: "08:00", startHour: 8 },
  { id: "SORE", label: "Shift Sore", time: "16:00", startHour: 16 },
  { id: "MALAM", label: "Shift Malam", time: "24:00", startHour: 0 },
];

const GOOD_DAMAGE = ["Good", "Damage"];
const CLEAN_DIRTY = ["Clean", "Dirty"];
const SWITCH = ["Auto", "Manual", "Off"];
const LEVEL = ["Full", "Medium", "Low"];

function choice(key, label, options, bad = []) {
  return { key, label, type: "choice", options, bad };
}
const good = (key, label) => choice(key, label, GOOD_DAMAGE, ["Damage"]);
const clean = (key, label) => choice(key, label, CLEAN_DIRTY, ["Dirty"]);
const selector = (key, label) => choice(key, label, SWITCH, ["Off"]);
const level = (key, label) => choice(key, label, LEVEL, ["Low"]);
const number = (key, label, unit = "", extra = {}) => ({ key, label, type: "number", unit, ...extra });
const meter = (key, label, unit) => number(key, label, unit, { meter: true });
const evidence = (label = "Foto bukti pengecekan") => [{ key: "bukti", label }];

function sdp(prefix) {
  return [
    choice(`${prefix}_source`, "Power source", ["PLN", "Genset"]),
    good(`${prefix}_mcb`, "MCB"),
    choice(`${prefix}_phase`, "Lampu indikator 3 phase", ["ON", "R OFF", "S OFF", "T OFF"], ["R OFF", "S OFF", "T OFF"]),
    good(`${prefix}_cable`, "Koneksi kabel"),
    good(`${prefix}_ampere`, "Ampere meter"),
    good(`${prefix}_volt`, "Volt meter"),
    clean(`${prefix}_clean`, "Kebersihan"),
  ];
}

function ats(prefix) {
  return [
    choice(`${prefix}_source`, "Power source", ["PLN", "Genset"]),
    good(`${prefix}_mcb`, "MCB"),
    good(`${prefix}_contactor`, "Kontaktor"),
    good(`${prefix}_cable`, "Koneksi kabel"),
    good(`${prefix}_selector`, "Selector switch"),
    choice(`${prefix}_light`, "Lampu indikator", ["ON", "OFF"], ["OFF"]),
    clean(`${prefix}_clean`, "Kebersihan"),
  ];
}

export const CHECKLIST_FORMS = [
  {
    id: "water-pdam",
    title: "Water Meter PDAM",
    area: "Area depan",
    frequency: "DAILY",
    groups: [{
      title: "Meteran PDAM",
      fields: [1, 2, 3, 4].map((index) => meter(`pdam${index}`, `PDAM ${index}`, "m³")),
    }],
    slots: [1, 2, 3, 4].map((index) => ({ key: `pdam${index}`, label: `Foto meteran PDAM ${index}` })),
  },
  {
    id: "kwh-meter",
    title: "Electric Meter KWH",
    area: "Area depan & Room KWH",
    frequency: "DAILY",
    groups: [
      {
        title: "KWH Pos Security",
        fields: [meter("sec_wbp", "WBP", "kWh"), meter("sec_lwbp", "LWBP", "kWh"), meter("sec_kvarh", "KVARH", "kVARh")],
      },
      {
        title: "KWH Umum",
        fields: [meter("pub_wbp", "WBP", "kWh"), meter("pub_lwbp", "LWBP", "kWh"), meter("pub_kvarh", "KVARH", "kVARh")],
      },
    ],
    slots: [{ key: "security", label: "Foto KWH Pos Security" }, { key: "umum", label: "Foto KWH Umum" }],
  },
  {
    id: "water-gym",
    title: "Water Meter Gym",
    area: "Area lantai 3 block B",
    frequency: "DAILY",
    groups: [{ title: "Meteran air gym", fields: [meter("gym", "Meteran air gym", "m³")] }],
    slots: evidence("Foto meteran air gym"),
  },
  {
    id: "water-tanah",
    title: "Water Meter Air Tanah (ABT)",
    area: "Area pump room",
    frequency: "DAILY",
    groups: [{ title: "Meteran air tanah", fields: [meter("abt", "ABT / air tanah", "m³")] }],
    slots: evidence("Foto meteran air tanah"),
  },
  {
    id: "kwh-room",
    title: "KWH Room (SDP & ATS)",
    area: "Area room KWH",
    frequency: "SHIFT",
    groups: [
      { title: "SDP AB", fields: sdp("sdpab") },
      { title: "SDP CDE", fields: sdp("sdpcde") },
      { title: "ATS Kolektif AB", fields: ats("atsab") },
      { title: "ATS Kolektif CDE", fields: ats("atscde") },
      {
        title: "Ruangan",
        fields: [
          choice("exhaust", "Exhaust fan", ["ON", "OFF", "Broken"], ["Broken"]),
          clean("exhaust_clean", "Kebersihan exhaust fan"),
          number("kwh_token", "KWH token", "kWh"),
          clean("room_clean", "Kebersihan ruangan"),
          choice("room_temp", "Kondisi ruangan", ["Cool", "Warm", "Hot", "Flooding"], ["Hot", "Flooding"]),
        ],
      },
    ],
    slots: evidence(),
  },
  {
    id: "ats-genset",
    title: "ATS Genset",
    area: "Area genset",
    frequency: "SHIFT",
    groups: [{
      title: "Panel ATS",
      fields: [
        choice("phase_light", "Lampu indikator 3 phase", ["ON", "OFF"], ["OFF"]),
        number("amp_r", "Ampere phase R", "A"),
        number("amp_s", "Ampere phase S", "A"),
        number("amp_t", "Ampere phase T", "A"),
        number("volt_1", "Tegangan 1 phase", "V"),
        number("volt_3", "Tegangan 3 phase", "V"),
        selector("selector", "Selector switch"),
        good("overall", "Kondisi keseluruhan"),
      ],
    }],
    slots: evidence(),
  },
  {
    id: "genset-500",
    title: "Genset 500 kVA",
    area: "Area genset",
    frequency: "SHIFT",
    groups: [{
      title: "Genset",
      fields: [
        level("oil", "Oil level"),
        level("battery_water", "Air aki"),
        number("battery_volt", "Tegangan aki", "V"),
        good("battery_cable", "Konektor kabel aki"),
        choice("radiator", "Air radiator", ["Good", "Low", "Leaking"], ["Low", "Leaking"]),
        choice("selector", "Selector switch (Deepsea)", ["Off", "Auto", "Manual"], ["Off"]),
        number("fuel", "Level BBM", "%"),
        good("body", "Kondisi body"),
      ],
    }],
    slots: evidence(),
  },
  {
    id: "generator-record",
    title: "Generator Operation Record",
    area: "Area genset",
    frequency: "WEEKLY",
    groups: [{
      title: "Warming up & backup running",
      fields: [
        number("volt_3", "Tegangan 3 phase", "V"),
        number("volt_1", "Tegangan 1 phase", "V"),
        number("freq", "Frekuensi", "Hz"),
        number("rpm", "RPM"),
        text("ampere", "Ampere (R/S/T)"),
        number("kw", "KW", "kW"),
        number("oil_pressure", "Tekanan oli", "PSI"),
        number("temperature", "Temperatur", "°C"),
        number("fuel_before", "Level BBM sebelum", "%"),
        number("fuel_after", "Level BBM sesudah", "%"),
      ],
    }],
    slots: evidence("Foto panel generator"),
  },
  {
    id: "hydrant-pump",
    title: "Hydrant Pump",
    area: "Area genset",
    frequency: "SHIFT",
    groups: [{
      title: "Pompa hydrant",
      fields: [
        selector("jockey_switch", "Jockey pump switch"),
        choice("jockey_cond", "Kondisi jockey pump", ["Clean", "Dirty", "Leaking", "Corrosion", "Damage"], ["Dirty", "Leaking", "Corrosion", "Damage"]),
        selector("electric_switch", "Electric pump switch"),
        choice("electric_cond", "Kondisi electric pump", ["Clean", "Dirty", "Leaking", "Corrosion", "Damage"], ["Dirty", "Leaking", "Corrosion", "Damage"]),
        choice("diesel_cond", "Kondisi diesel pump", ["Clean", "Dirty", "Leaking", "Corrosion", "Damage"], ["Dirty", "Leaking", "Corrosion", "Damage"]),
        selector("diesel_switch", "Diesel pump switch"),
        number("battery_volt", "Tegangan aki", "V"),
        level("battery_water", "Air aki"),
        good("battery_cable", "Konektor kabel aki"),
        number("fuel", "Level tangki BBM", "%"),
        clean("room", "Kondisi ruangan"),
        number("pressure", "Tekanan air", "bar"),
      ],
    }],
    slots: evidence(),
  },
  {
    id: "gwt",
    title: "Ground Water Tank (GWT)",
    area: "Area pump room",
    frequency: "SHIFT",
    groups: [{
      title: "Ground water tank",
      fields: [
        number("water_level", "Water level", "%"),
        choice("supply", "Water supply", ["Deep well", "PDAM"]),
        choice("filter", "Water filter", ["Normal", "ON", "Off", "Damage"], ["Damage"]),
        choice("tank", "Kondisi tangki", ["Clean", "Dirty", "Leaking", "Damage"], ["Dirty", "Leaking", "Damage"]),
        good("wlc", "WLC / radar"),
        choice("deepwell_pump", "Deep well pump", ["ON", "OFF", "AUTO", "DAMAGE"], ["DAMAGE"]),
        choice(
          "pdam_tank",
          "Tangki PDAM",
          ["Full", "50%", "Floating valve function", "Floating valve unfunction", "Leaking", "Dirty"],
          ["Floating valve unfunction", "Leaking", "Dirty"],
        ),
      ],
    }],
    slots: evidence(),
  },
  {
    id: "booster-pump",
    title: "Booster Pump",
    area: "Area pump room",
    frequency: "SHIFT",
    groups: [{
      title: "Booster pump",
      fields: [
        number("pressure", "Tekanan air", "bar"),
        selector("selector", "Selector switch"),
        choice("pump_on", "Pompa menyala", ["OFF", "Pump 1", "Pump 2", "Pump 3"]),
        good("pump", "Kondisi pompa"),
        good("panel", "Kondisi panel listrik"),
        clean("room", "Kondisi ruangan"),
      ],
    }],
    slots: evidence(),
  },
  {
    id: "stp-sumpit",
    title: "Sumpit STP",
    area: "Area STP",
    frequency: "SHIFT",
    groups: [{
      title: "Pompa sumpit",
      fields: [
        selector("selector", "Selector switch"),
        good("phase_light", "Lampu indikator 3 phase"),
        number("ampere", "Ampere", "A"),
        number("voltage", "Tegangan", "V"),
        choice("pump_on", "Pompa menyala", ["OFF", "Pump 1", "Pump 2", "Pump 1 & 2"]),
        good("pump", "Kondisi pompa 1 & 2"),
        good("mcb", "MCB & kontaktor"),
        good("timer", "Timer"),
        choice("piping", "Koneksi pipa", ["Good", "Leaking"], ["Leaking"]),
        good("manhole", "Kondisi manhole"),
      ],
    }],
    slots: evidence(),
  },
  {
    id: "stp-panel",
    title: "Panel & Pompa STP",
    area: "Area STP",
    frequency: "SHIFT",
    groups: [{
      title: "Panel & pompa STP",
      fields: [
        good("panel", "Kondisi panel listrik"),
        good("phase_light", "Lampu indikator 3 phase"),
        selector("selector", "Posisi selector switch"),
        number("ampere", "Ampere", "A"),
        number("voltage", "Tegangan", "V"),
        good("timer", "Timer"),
        good("mcb", "MCB & kontaktor"),
        good("pump1", "Blower & motor pompa 1"),
        good("pump2", "Blower & motor pompa 2"),
        good("biotank", "Kondisi bio tank"),
        clean("room", "Kondisi ruangan"),
        choice("water_result", "Hasil air", ["Clear", "Cloudy", "Smelly"], ["Cloudy", "Smelly"]),
      ],
    }],
    slots: evidence(),
  },
];

function text(key, label) {
  return { key, label, type: "text" };
}

export function checklistForm(id) {
  return CHECKLIST_FORMS.find((form) => form.id === id) || null;
}

export function formFields(form) {
  return form.groups.flatMap((group) => group.fields.map((field) => ({ ...field, group: group.title })));
}

export function checklistDateKey(date = new Date(), timeZone = "Asia/Makassar") {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/** Shift aktif berdasarkan jam setempat: pagi 08-16, sore 16-24, malam 00-08. */
export function currentChecklistShift(date = new Date(), timeZone = "Asia/Makassar") {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(date));
  if (hour >= 16) return "SORE";
  if (hour >= 8) return "PAGI";
  return "MALAM";
}

export function checklistSlot(form, date, shift) {
  if (form.frequency === "DAILY") return date;
  if (form.frequency === "WEEKLY") return `W:${checklistWeekStart(date)}`;
  return `${date}:${shift}`;
}

/** Senin pada minggu dari tanggal YYYY-MM-DD. */
export function checklistWeekStart(date) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

/** Form yang jatuh tempo pada shift ini: harian di shift pagi, mingguan di shift pagi hari Senin/Jumat. */
export function checklistDueForms(date, shift) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return CHECKLIST_FORMS.filter((form) => {
    if (form.frequency === "SHIFT") return true;
    if (shift !== "PAGI") return false;
    if (form.frequency === "DAILY") return true;
    return weekday === 1 || weekday === 5;
  });
}

export const CHECKLIST_REPEAT_AFTER_HOURS = 4;

/** Pesan pengingat; `repeat` menandai pengingat susulan yang hanya memuat form belum terisi. */
export function checklistReminderText({ shift, forms, repeat = false, url = "" }) {
  const shiftDef = CHECKLIST_SHIFTS.find((item) => item.id === shift);
  const lines = [repeat
    ? `⏰ *Pengingat susulan Checklist ${shiftDef?.label || ""}* - masih belum terisi:`
    : `📋 *Checklist ${shiftDef?.label || ""}* (${shiftDef?.time || ""}) - mohon diisi:`];
  const byArea = new Map();
  for (const form of forms) {
    if (!byArea.has(form.area)) byArea.set(form.area, []);
    const tag = form.frequency === "DAILY" ? " (harian)" : form.frequency === "WEEKLY" ? " (mingguan)" : "";
    byArea.get(form.area).push(`${form.title}${tag}`);
  }
  for (const [area, titles] of byArea) {
    lines.push("", `*${area}*`, ...titles.map((title) => `• ${title}`));
  }
  lines.push("", "Isi lewat menu *Checklist Harian* di website, lengkap dengan foto bukti.");
  if (url) lines.push(url);
  return lines.join("\n");
}

function parseNumber(value) {
  if (value === "" || value === null || value === undefined) return NaN;
  return Number(String(value).trim().replace(",", "."));
}

/**
 * Validasi jawaban terhadap template. Mengembalikan `{ answers, warnings }`
 * atau melempar Error berisi daftar isian yang belum benar.
 */
export function evaluateChecklist(form, rawAnswers = {}, lastReadings = {}) {
  const answers = {};
  const warnings = [];
  const problems = [];
  for (const field of formFields(form)) {
    const raw = rawAnswers[field.key];
    const empty = raw === undefined || raw === null || String(raw).trim() === "";
    if (empty) {
      problems.push(`${field.label} belum diisi`);
      continue;
    }
    if (field.type === "choice") {
      if (!field.options.includes(raw)) {
        problems.push(`${field.label}: pilihan tidak valid`);
        continue;
      }
      answers[field.key] = raw;
      if (field.bad?.includes(raw)) warnings.push({ key: field.key, label: field.label, message: `${field.label}: ${raw}` });
    } else if (field.type === "number") {
      const value = parseNumber(raw);
      if (!Number.isFinite(value) || value < 0) {
        problems.push(`${field.label} harus berupa angka`);
        continue;
      }
      answers[field.key] = value;
      const previous = Number(lastReadings[field.key]);
      if (field.meter && Number.isFinite(previous) && lastReadings[field.key] !== undefined && value < previous) {
        warnings.push({
          key: field.key,
          label: field.label,
          message: `${field.label}: ${value} lebih kecil dari catatan sebelumnya (${previous})`,
        });
      }
    } else {
      answers[field.key] = String(raw).replace(/\s+/g, " ").trim().slice(0, 200);
    }
  }
  if (problems.length) {
    const error = new Error(problems.slice(0, 5).join("; ") + (problems.length > 5 ? ` (+${problems.length - 5} lainnya)` : ""));
    error.statusCode = 400;
    throw error;
  }
  return { answers, warnings };
}
