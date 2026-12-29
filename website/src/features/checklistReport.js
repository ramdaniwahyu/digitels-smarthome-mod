/** Laporan Excel Checklist Harian (jawaban + foto bukti tertanam). */
import { CHECKLIST_SHIFTS, checklistForm, formFields } from "../../bot/shared/checklists.js";
import { makeXlsxBlob } from "./xlsx.js";

const PHOTO_COLUMN_START = 9;

async function thumbnailFromBlob(source) {
  const bitmap = await createImageBitmap(source);
  try {
    const scale = Math.min(1, 1200 / bitmap.width, 900 / bitmap.height);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const displayScale = Math.min(1, 150 / width, 100 / height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const jpeg = await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Konversi foto gagal"))), "image/jpeg", 0.8);
    });
    return {
      bytes: new Uint8Array(await jpeg.arrayBuffer()),
      widthPx: Math.max(1, Math.round(width * displayScale)),
      heightPx: Math.max(1, Math.round(height * displayScale)),
    };
  } finally {
    bitmap.close?.();
  }
}

export function checklistAnswerSummary(entry) {
  const form = checklistForm(entry.form_id);
  if (!form) return "";
  return formFields(form)
    .filter((field) => entry.answers?.[field.key] !== undefined && entry.answers[field.key] !== "")
    .map((field) => `${field.label}: ${entry.answers[field.key]}${field.unit && field.type === "number" ? ` ${field.unit}` : ""}`)
    .join("; ");
}

export function checklistReportRows(entries) {
  const photoCount = Math.max(1, ...entries.map((entry) => entry.photos.length));
  const header = ["Tanggal", "Shift", "Area", "Form", "Pencatat", "Dicatat pada", "Isian", "Peringatan / Catatan"];
  header.push("", ...Array.from({ length: photoCount }, (_, index) => `Foto ${index + 1}`));
  return { header, photoCount };
}

export async function downloadChecklistExcel({ apiRequest, from, to, onProgress = () => {} }) {
  const result = await apiRequest(`/checklists/export?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, {
    cache: "no-store",
  });
  const entries = Array.isArray(result.entries) ? result.entries : [];
  if (!entries.length) throw new Error("Tidak ada data checklist pada rentang tanggal tersebut.");

  const { header, photoCount } = checklistReportRows(entries);
  const rows = [header];
  const images = [];
  const shiftName = (id) => CHECKLIST_SHIFTS.find((shift) => shift.id === id)?.label || "";

  for (const [index, entry] of entries.entries()) {
    const created = new Date(entry.created_at || "");
    const warnings = entry.warnings?.length ? `⚠ ${entry.warnings.join("; ")}` : "";
    const row = [
      entry.date,
      shiftName(entry.shift) || (entry.slot?.startsWith("W:") ? "Mingguan" : "Harian"),
      entry.area,
      entry.form_title,
      entry.recorded_by,
      Number.isNaN(created.getTime()) ? "" : created.toLocaleString("id-ID", { timeZone: "Asia/Makassar" }),
      checklistAnswerSummary(entry),
      [warnings, entry.note].filter(Boolean).join(" | "),
      "",
    ];
    for (let slot = 0; slot < photoCount; slot += 1) row.push("");
    rows.push(row);
    const rowNumber = rows.length;

    for (const [photoIndex, photo] of entry.photos.entries()) {
      const column = PHOTO_COLUMN_START + photoIndex;
      if (!photo.url) {
        row[column] = "Tidak ada foto";
        continue;
      }
      onProgress(`Memuat foto ${index + 1}/${entries.length}...`);
      try {
        const response = await fetch(photo.url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const thumb = await thumbnailFromBlob(await response.blob());
        images.push({ ...thumb, row: rowNumber, column, description: `${entry.form_title} ${photo.key}` });
      } catch {
        row[column] = "Foto gagal dimuat";
      }
    }
  }

  const widths = [12, 14, 20, 30, 18, 22, 70, 40, 2, ...Array.from({ length: photoCount }, () => 24)];
  return {
    blob: makeXlsxBlob(rows, widths, { sheetName: "Checklist Harian", images }),
    count: entries.length,
  };
}
