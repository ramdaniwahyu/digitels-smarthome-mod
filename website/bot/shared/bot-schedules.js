export const BOT_SCHEDULE_FREQUENCIES = [
  "DAILY",
  "WEEKLY",
  "MONTHLY",
  "QUARTERLY",
  "SEMIANNUAL",
  "ANNUAL",
];

export const BOT_SCHEDULE_WEEKDAYS = [
  { value: 1, label: "Senin" },
  { value: 2, label: "Selasa" },
  { value: 3, label: "Rabu" },
  { value: 4, label: "Kamis" },
  { value: 5, label: "Jumat" },
  { value: 6, label: "Sabtu" },
  { value: 7, label: "Minggu" },
];

const MONTH_INTERVALS = {
  MONTHLY: 1,
  QUARTERLY: 3,
  SEMIANNUAL: 6,
  ANNUAL: 12,
};

const WEEKDAY_NUMBERS = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

function localParts(date, timezone) {
  const values = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(date).map(({ type, value }) => [type, value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    weekday: WEEKDAY_NUMBERS[values.weekday],
  };
}

function localDateToUtc(parts, timezone) {
  const target = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  let timestamp = target;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const observed = localParts(new Date(timestamp), timezone);
    const observedAsUtc = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute,
    );
    const correction = target - observedAsUtc;
    if (!correction) break;
    timestamp += correction;
  }
  const result = new Date(timestamp);
  const observed = localParts(result, timezone);
  if (
    observed.year !== parts.year ||
    observed.month !== parts.month ||
    observed.day !== parts.day ||
    observed.hour !== parts.hour ||
    observed.minute !== parts.minute
  ) {
    throw new Error("Waktu jadwal tidak valid untuk zona waktu yang dipilih.");
  }
  return result;
}

export function parseScheduleStart(value, timezone = "Asia/Makassar") {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value || ""));
  if (!match) throw new Error("Tanggal dan waktu mulai jadwal wajib diisi.");
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const parts = {
    year: Number(yearText),
    month: Number(monthText),
    day: Number(dayText),
    hour: Number(hourText),
    minute: Number(minuteText),
  };
  const check = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute));
  if (
    check.getUTCFullYear() !== parts.year ||
    check.getUTCMonth() + 1 !== parts.month ||
    check.getUTCDate() !== parts.day ||
    parts.hour > 23 ||
    parts.minute > 59
  ) {
    throw new Error("Tanggal dan waktu mulai jadwal tidak valid.");
  }
  return localDateToUtc(parts, timezone);
}

function parseWeekdays(value) {
  const raw = Array.isArray(value) ? value : (() => {
    try {
      return JSON.parse(String(value || "[]"));
    } catch {
      return [];
    }
  })();
  return [...new Set(raw.map(Number).filter((day) => Number.isInteger(day) && day >= 1 && day <= 7))].sort();
}

export function nextScheduleOccurrence(schedule, after = new Date(), timezone = "Asia/Makassar") {
  const start = new Date(schedule.start_at);
  if (!Number.isFinite(start.getTime())) throw new Error("Tanggal mulai jadwal tersimpan tidak valid.");
  const frequency = String(schedule.frequency || "").toUpperCase();
  if (!BOT_SCHEDULE_FREQUENCIES.includes(frequency)) throw new Error("Frekuensi jadwal tidak valid.");
  const weekdays = parseWeekdays(schedule.weekdays);
  if (frequency === "WEEKLY" && weekdays.length === 0) {
    throw new Error("Pilih minimal satu hari untuk jadwal mingguan.");
  }

  const startParts = localParts(start, timezone);
  const afterDate = new Date(after);
  if (!Number.isFinite(afterDate.getTime())) throw new Error("Waktu acuan jadwal tidak valid.");
  const afterParts = localParts(afterDate, timezone);
  const startDay = Date.UTC(startParts.year, startParts.month - 1, startParts.day);
  const afterDay = Date.UTC(afterParts.year, afterParts.month - 1, afterParts.day);
  let cursor = new Date(Math.max(startDay, afterDay));
  const intervalMonths = MONTH_INTERVALS[frequency] || 0;
  const requestedDay = Math.max(1, Math.min(31, Number(schedule.day_of_month) || startParts.day));

  for (let offset = 0; offset < 3700; offset += 1) {
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth() + 1;
    const day = cursor.getUTCDate();
    const candidateParts = { year, month, day, hour: startParts.hour, minute: startParts.minute };
    const weekday = ((new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7) + 1;
    let matches = frequency === "DAILY" && (
      weekdays.length === 0 || weekdays.includes(weekday)
    );

    if (frequency === "WEEKLY") matches = weekdays.includes(weekday);
    if (intervalMonths) {
      const monthOffset = (year - startParts.year) * 12 + month - startParts.month;
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const scheduledDay = requestedDay > lastDay
        ? (schedule.month_end === "last-day" ? lastDay : -1)
        : requestedDay;
      matches = monthOffset >= 0 && monthOffset % intervalMonths === 0 && day === scheduledDay;
    }

    if (matches) {
      const candidate = localDateToUtc(candidateParts, timezone);
      if (candidate >= start && candidate > afterDate) return candidate.toISOString();
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  throw new Error("Jadwal berikutnya tidak dapat dihitung dalam rentang 10 tahun.");
}

export function normalizeScheduleInput(input, {
  timezone = "Asia/Makassar",
  now = new Date(),
} = {}) {
  const name = String(input.name || "").trim();
  const description = String(input.description || "").trim();
  const frequency = String(input.frequency || "").trim().toUpperCase();
  const groupId = String(input.group_id || "").trim();
  const groupName = String(input.group_name || "").trim();
  if (!name || name.length > 100) throw new Error("Nama jadwal wajib diisi (maksimal 100 karakter).");
  if (!description || description.length > 1000) throw new Error("Deskripsi jadwal wajib diisi (maksimal 1000 karakter).");
  if (!BOT_SCHEDULE_FREQUENCIES.includes(frequency)) throw new Error("Frekuensi jadwal tidak valid.");
  if (!groupId.endsWith("@g.us")) throw new Error("Pilih grup WhatsApp tujuan yang valid.");

  const start = parseScheduleStart(input.start_at, timezone);
  if (start.getTime() < new Date(now).getTime() + 60 * 60 * 1000) {
    throw new Error("Waktu mulai jadwal harus minimal satu jam dari sekarang agar pengingat dapat dikirim sebelumnya.");
  }
  const weekdays = parseWeekdays(input.weekdays);
  if (["DAILY", "WEEKLY"].includes(frequency) && weekdays.length === 0) {
    throw new Error(`Pilih minimal satu hari untuk jadwal ${frequency === "DAILY" ? "harian" : "mingguan"}.`);
  }
  const startParts = localParts(start, timezone);
  const requestedDay = Number(input.day_of_month || startParts.day);
  if (!Number.isInteger(requestedDay) || requestedDay < 1 || requestedDay > 31) {
    throw new Error("Tanggal pengulangan bulanan harus antara 1 dan 31.");
  }

  const schedule = {
    name,
    description,
    frequency,
    weekdays: ["DAILY", "WEEKLY"].includes(frequency) ? weekdays : [],
    day_of_month: intervalMonthsForFrequency(frequency) ? requestedDay : startParts.day,
    month_end: "last-day",
    start_at: start.toISOString(),
    group_id: groupId,
    group_name: groupName,
    reminder_minutes: 60,
  };
  return {
    ...schedule,
    next_run_at: nextScheduleOccurrence(schedule, new Date(new Date(now).getTime() - 1), timezone),
  };
}

function intervalMonthsForFrequency(frequency) {
  return MONTH_INTERVALS[frequency] || 0;
}

export const OVERDUE_REMINDER_DELAY_MS = 8 * 60 * 60 * 1000;

/** Batas penyelesaian: akhir hari (harian), akhir minggu (mingguan), akhir bulan (bulanan dst.). */
export function scheduleDueAt(frequency, scheduledFor, timezone = "Asia/Makassar") {
  const scheduled = new Date(scheduledFor);
  if (!Number.isFinite(scheduled.getTime())) return "";
  const parts = localParts(scheduled, timezone);
  const endOf = { hour: 23, minute: 59 };
  let target;
  if (String(frequency).toUpperCase() === "WEEKLY") {
    const base = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + (7 - parts.weekday)));
    target = { year: base.getUTCFullYear(), month: base.getUTCMonth() + 1, day: base.getUTCDate(), ...endOf };
  } else if (intervalMonthsForFrequency(String(frequency).toUpperCase())) {
    const lastDay = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
    target = { year: parts.year, month: parts.month, day: lastDay, ...endOf };
  } else {
    target = { year: parts.year, month: parts.month, day: parts.day, ...endOf };
  }
  return localDateToUtc(target, timezone).toISOString();
}
