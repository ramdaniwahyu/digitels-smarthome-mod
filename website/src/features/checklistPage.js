/**
 * Halaman Checklist Harian (pengganti Google Form) - mobile first.
 * State isian disimpan di level modul agar tidak hilang ketika aplikasi dirender ulang.
 */
import {
  CHECKLIST_FORMS,
  CHECKLIST_SHIFTS,
  checklistDateKey,
  checklistForm,
  checklistSlot,
  checklistWeekStart,
  currentChecklistShift,
  formFields,
} from "../../bot/shared/checklists.js";
import { downloadChecklistExcel } from "./checklistReport.js";

const PHOTO_MAX_SIDE = 1280;
const PHOTO_QUALITY = 0.72;

const ui = {
  date: checklistDateKey(),
  shift: currentChecklistShift(),
  entries: [],
  lastReadings: {},
  loading: false,
  loadedAt: 0,
  activeForm: "",
  answers: {},
  photos: {},
  note: "",
  formError: "",
  submitting: false,
  viewEntry: "",
  exportOpen: false,
  exportFrom: checklistDateKey(),
  exportTo: checklistDateKey(),
  exporting: false,
  exportStatus: "",
  userName: "",
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function shiftLabel(id) {
  return CHECKLIST_SHIFTS.find((shift) => shift.id === id)?.label || id;
}

function entryFor(form) {
  const slot = checklistSlot(form, ui.date, ui.shift);
  return ui.entries.find((entry) => entry.form_id === form.id && entry.slot === slot) || null;
}

/** Peringatan langsung saat mengisi: pilihan bermasalah atau meteran turun dari catatan sebelumnya. */
export function liveFieldWarning(form, field, value, lastReadings = {}) {
  if (value === undefined || value === "") return "";
  if (field.type === "choice" && field.bad?.includes(value)) return `${value} - akan ditandai sebagai peringatan`;
  if (field.type === "number" && field.meter) {
    const previous = lastReadings[form.id]?.[field.key];
    const number = Number(String(value).replace(",", "."));
    if (previous !== undefined && Number.isFinite(number) && number < Number(previous)) {
      return `Lebih kecil dari catatan sebelumnya (${previous})`;
    }
  }
  return "";
}

function formatValue(field, value) {
  if (value === undefined || value === null || value === "") return "-";
  return field.unit ? `${value} ${field.unit}` : String(value);
}

function renderFieldInput(form, field) {
  const value = ui.answers[field.key] ?? "";
  const warning = liveFieldWarning(form, field, value, ui.lastReadings);
  let control = "";
  if (field.type === "choice") {
    control = `<div class="chk-options">${field.options
      .map((option) => {
        const bad = field.bad?.includes(option) ? " chk-bad" : "";
        return `<button type="button" class="chk-opt${bad}${value === option ? " active" : ""}" data-chk-choice="${escapeHtml(field.key)}" data-value="${escapeHtml(option)}">${escapeHtml(option)}</button>`;
      })
      .join("")}</div>`;
  } else if (field.type === "number") {
    const previous = field.meter ? ui.lastReadings[form.id]?.[field.key] : undefined;
    control = `<input class="input" type="text" inputmode="decimal" data-chk-input="${escapeHtml(field.key)}" value="${escapeHtml(value)}" placeholder="${field.unit ? escapeHtml(field.unit) : "Angka"}">${previous !== undefined ? `<span class="helper-text">Catatan sebelumnya: ${escapeHtml(previous)}</span>` : ""}`;
  } else {
    control = `<input class="input" type="text" maxlength="200" data-chk-input="${escapeHtml(field.key)}" value="${escapeHtml(value)}">`;
  }
  return `<div class="chk-field"><span class="field-label">${escapeHtml(field.label)}${field.unit && field.type === "choice" ? ` (${escapeHtml(field.unit)})` : ""}</span>${control}<p class="chk-warn" data-chk-warn="${escapeHtml(field.key)}">${warning ? escapeHtml(warning) : ""}</p></div>`;
}

function renderPhotoSlot(slot) {
  const photo = ui.photos[slot.key];
  return `<div class="chk-photo">
    <span class="field-label">${escapeHtml(slot.label)} <strong style="color:#b3261e">*</strong></span>
    ${photo ? `<img src="${photo}" alt="${escapeHtml(slot.label)}">` : ""}
    <button class="btn-secondary chk-photo-btn" type="button" data-chk-cam="${escapeHtml(slot.key)}">
      <span class="material-symbols-outlined">photo_camera</span>${photo ? "Foto ulang" : "Ambil foto"}
    </button>
    <input type="file" accept="image/*" capture="environment" hidden data-chk-photo="${escapeHtml(slot.key)}">
  </div>`;
}

function modal(title, subtitle, body, footer = "", closeAttr = "data-chk-cancel") {
  return `<div class="chk-modal" role="dialog" aria-modal="true">
    <div class="chk-modal-card">
      <header class="chk-modal-head"><div><p class="label">${escapeHtml(subtitle)}</p><h2>${escapeHtml(title)}</h2></div>
        <button class="icon-btn" type="button" ${closeAttr} aria-label="Tutup"><span class="material-symbols-outlined">close</span></button></header>
      <div class="chk-modal-body">${body}</div>
      ${footer ? `<footer class="chk-modal-foot">${footer}</footer>` : ""}
    </div>
  </div>`;
}

const FREQUENCY_LABELS = { DAILY: "Harian", SHIFT: "Per shift", WEEKLY: "Mingguan" };

function periodLabel(form) {
  if (form.frequency === "DAILY") return `Harian - ${ui.date}`;
  if (form.frequency === "WEEKLY") return `Mingguan - minggu ${checklistWeekStart(ui.date)}`;
  return `${shiftLabel(ui.shift)} - ${ui.date}`;
}

function renderActiveForm(form) {
  const entry = entryFor(form);
  const body = entry
    ? `<p class="helper-text">${escapeHtml(form.title)} untuk periode ini sudah diisi oleh ${escapeHtml(entry.recorded_by)}.</p>`
    : `<p class="helper-text">${escapeHtml(periodLabel(form))}</p>
    ${form.groups
      .map((group) => `<fieldset class="chk-group"><legend>${escapeHtml(group.title)}</legend>${group.fields.map((field) => renderFieldInput(form, field)).join("")}</fieldset>`)
      .join("")}
    <fieldset class="chk-group"><legend>Foto bukti</legend>${form.slots.map(renderPhotoSlot).join("")}</fieldset>
    <label class="field-label">Catatan (opsional)
      <input class="input" type="text" maxlength="300" data-chk-note value="${escapeHtml(ui.note)}">
    </label>
    ${ui.formError ? `<p class="helper-text" style="color:#b3261e">${escapeHtml(ui.formError)}</p>` : ""}`;
  const footer = entry
    ? ""
    : `<button class="btn-secondary" type="button" data-chk-cancel>Batal</button><button class="btn-primary" type="button" data-chk-submit ${ui.submitting ? "disabled" : ""}>${ui.submitting ? "Menyimpan..." : "Simpan Checklist"}</button>`;
  return modal(form.title, form.area, body, footer);
}

function renderEntryDetail(entry, isAdmin) {
  const form = checklistForm(entry.form_id);
  if (!form) return "";
  const warned = new Set((entry.warnings || []).map((item) => item.key));
  const body = `
    <p class="helper-text">${escapeHtml(entry.recorded_by)} - ${escapeHtml(new Date(entry.created_at).toLocaleString("id-ID"))}${entry.shift ? ` - ${escapeHtml(shiftLabel(entry.shift))}` : ""}</p>
    ${entry.warnings?.length ? `<div class="chk-warn-box">${entry.warnings.map((item) => `<p>${escapeHtml(item.message)}</p>`).join("")}</div>` : ""}
    <table class="chk-table"><tbody>${formFields(form)
      .map((field) => `<tr class="${warned.has(field.key) ? "chk-row-warn" : ""}"><th>${escapeHtml(field.label)}</th><td>${escapeHtml(formatValue(field, entry.answers[field.key]))}</td></tr>`)
      .join("")}</tbody></table>
    <div class="chk-photos">${(entry.photos || []).filter((photo) => photo.url).map((photo) => `<a href="${escapeHtml(photo.url)}" target="_blank" rel="noopener"><img src="${escapeHtml(photo.url)}" alt="Foto bukti"></a>`).join("")}</div>
    ${entry.note ? `<p class="helper-text">Catatan: ${escapeHtml(entry.note)}</p>` : ""}`;
  const footer = isAdmin ? `<button class="btn-secondary" type="button" data-chk-delete="${escapeHtml(entry.id)}">Hapus catatan</button>` : "";
  return modal(entry.form_title, entry.area, body, footer, "data-chk-close-entry");
}

function renderFormList() {
  const areas = [...new Set(CHECKLIST_FORMS.map((form) => form.area))];
  return `<section class="panel chk-compact">${areas
    .map((area) => {
      const rows = CHECKLIST_FORMS.filter((form) => form.area === area)
        .map((form) => {
          const entry = entryFor(form);
          const state = entry ? (entry.has_warning ? "warn" : "ok") : "todo";
          const icon = entry ? (entry.has_warning ? "warning" : "check_circle") : "radio_button_unchecked";
          const meta = `${FREQUENCY_LABELS[form.frequency]}${entry ? ` · ${entry.recorded_by}` : ""}`;
          const attr = entry ? `data-chk-view="${escapeHtml(entry.id)}"` : `data-chk-open="${escapeHtml(form.id)}"`;
          return `<button type="button" class="chk-row chk-${state}" ${attr}>
            <span class="material-symbols-outlined">${icon}</span>
            <span class="chk-row-text"><strong>${escapeHtml(form.title)}</strong><small>${escapeHtml(meta)}</small></span>
            <span class="chk-row-action">${entry ? "Lihat" : "Isi"}</span>
          </button>`;
        })
        .join("");
      return `<h3 class="chk-area">${escapeHtml(area)}</h3>${rows}`;
    })
    .join("")}</section>`;
}

function renderPage(isAdmin) {
  const done = CHECKLIST_FORMS.filter((form) => entryFor(form)).length;
  const warned = CHECKLIST_FORMS.filter((form) => entryFor(form)?.has_warning).length;
  const active = ui.activeForm ? checklistForm(ui.activeForm) : null;
  const viewing = ui.viewEntry ? ui.entries.find((entry) => entry.id === ui.viewEntry) : null;
  return `<div class="chk-page">
    <section class="panel chk-top">
      <div class="chk-top-row">
        <div><p class="label">Checklist</p><h2>${done}/${CHECKLIST_FORMS.length} selesai${warned ? ` <span class="chip chip-warn">${warned} peringatan</span>` : ""}</h2></div>
        <div class="chk-filters">
          <input class="input" type="date" data-chk-date value="${escapeHtml(ui.date)}" aria-label="Tanggal">
          <select class="input" data-chk-shift aria-label="Shift">${CHECKLIST_SHIFTS.map((shift) => `<option value="${shift.id}" ${shift.id === ui.shift ? "selected" : ""}>${shift.label} (${shift.time})</option>`).join("")}</select>
          <button class="btn-secondary" type="button" data-chk-export-toggle><span class="material-symbols-outlined">download</span> Excel</button>
        </div>
      </div>
      ${ui.exportOpen ? `<div class="chk-top-row chk-export"><span class="helper-text">Laporan Excel + foto:</span>
        <label class="helper-text">Dari <input class="input" type="date" data-chk-from value="${escapeHtml(ui.exportFrom)}"></label>
        <label class="helper-text">Sampai <input class="input" type="date" data-chk-to value="${escapeHtml(ui.exportTo)}"></label>
        <button class="btn-primary" type="button" data-chk-export ${ui.exporting ? "disabled" : ""}>${escapeHtml(ui.exportStatus || "Unduh")}</button></div>` : ""}
      ${ui.error ? `<p class="helper-text" style="color:#b3261e">${escapeHtml(ui.error)}</p>` : ""}
    </section>
    ${renderFormList()}
    ${viewing ? renderEntryDetail(viewing, isAdmin) : ""}
    ${active ? renderActiveForm(active) : ""}
  </div>`;
}

function stampPhoto(canvas, lines) {
  const context = canvas.getContext("2d");
  const size = Math.max(14, Math.round(canvas.width / 40));
  const padding = Math.round(size * 0.6);
  const height = lines.length * size * 1.3 + padding * 2;
  context.fillStyle = "rgba(0, 0, 0, 0.55)";
  context.fillRect(0, canvas.height - height, canvas.width, height);
  context.fillStyle = "#ffffff";
  context.font = `600 ${size}px sans-serif`;
  context.textBaseline = "top";
  lines.forEach((line, index) => {
    context.fillText(line, padding, canvas.height - height + padding + index * size * 1.3, canvas.width - padding * 2);
  });
}

function photoStampLines() {
  const form = checklistForm(ui.activeForm);
  const now = new Date();
  const stamp = `${now.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" })} ${now.toLocaleTimeString("id-ID", { hour12: false })}`;
  return [stamp, [form?.title, ui.userName].filter(Boolean).join(" - ")];
}

function canvasToPhoto(source, width, height) {
  const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  stampPhoto(canvas, photoStampLines());
  return canvas.toDataURL("image/jpeg", PHOTO_QUALITY);
}

function readFileAsPhoto(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(canvasToPhoto(image, image.width, image.height));
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Foto tidak dapat dibaca"));
    };
    image.src = url;
  });
}

/** Kamera langsung di dalam aplikasi; mengembalikan null jika kamera tidak tersedia atau ditolak. */
async function captureFromCamera(label) {
  if (!navigator.mediaDevices?.getUserMedia) return null;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } },
      audio: false,
    });
  } catch {
    return null;
  }
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "chk-camera";
    overlay.innerHTML = `<video autoplay playsinline muted></video>
      <p class="chk-camera-label"></p>
      <div class="chk-camera-actions">
        <button type="button" class="btn-secondary" data-cam-cancel>Batal</button>
        <button type="button" class="btn-primary" data-cam-shot><span class="material-symbols-outlined">photo_camera</span>Ambil</button>
      </div>`;
    overlay.querySelector(".chk-camera-label").textContent = label;
    const video = overlay.querySelector("video");
    video.srcObject = stream;
    document.body.append(overlay);
    const finish = (photo) => {
      stream.getTracks().forEach((track) => track.stop());
      overlay.remove();
      resolve(photo || "");
    };
    overlay.querySelector("[data-cam-cancel]").addEventListener("click", () => finish(""));
    overlay.querySelector("[data-cam-shot]").addEventListener("click", () => {
      if (!video.videoWidth) return;
      finish(canvasToPhoto(video, video.videoWidth, video.videoHeight));
    });
  });
}

export function mountChecklistPage(root, context) {
  if (!root) return;
  const { apiRequest, isAdmin, userName } = context;
  ui.userName = userName;

  const rerender = () => {
    const scroll = root.querySelector(".chk-modal-body")?.scrollTop || 0;
    root.innerHTML = renderPage(isAdmin);
    const body = root.querySelector(".chk-modal-body");
    if (body) body.scrollTop = scroll;
    bind();
  };

  async function load() {
    ui.loading = true;
    ui.error = "";
    rerender();
    try {
      const result = await apiRequest(`/checklists?date=${encodeURIComponent(ui.date)}&t=${Date.now()}`, { cache: "no-store" });
      ui.entries = result.entries || [];
      ui.lastReadings = result.last_readings || {};
      ui.loadedAt = Date.now();
    } catch (error) {
      ui.error = error.message;
    }
    ui.loading = false;
    rerender();
  }

  function resetForm(formId = "") {
    ui.activeForm = formId;
    ui.answers = {};
    ui.photos = {};
    ui.note = "";
    ui.formError = "";
    ui.submitting = false;
  }

  async function submit() {
    const form = checklistForm(ui.activeForm);
    if (!form || ui.submitting) return;
    const missing = formFields(form).filter((field) => ui.answers[field.key] === undefined || String(ui.answers[field.key]).trim() === "");
    const missingPhotos = form.slots.filter((slot) => !ui.photos[slot.key]);
    if (missing.length || missingPhotos.length) {
      ui.formError = [
        missing.length ? `Belum diisi: ${missing.slice(0, 4).map((field) => field.label).join(", ")}${missing.length > 4 ? ` (+${missing.length - 4})` : ""}` : "",
        missingPhotos.length ? `Foto bukti wajib: ${missingPhotos.map((slot) => slot.label).join(", ")}` : "",
      ].filter(Boolean).join(". ");
      rerender();
      return;
    }
    ui.submitting = true;
    ui.formError = "";
    rerender();
    try {
      await apiRequest("/checklists", {
        method: "POST",
        body: JSON.stringify({
          form_id: form.id,
          date: ui.date,
          shift: ui.shift,
          answers: ui.answers,
          photos: ui.photos,
          note: ui.note,
          recorded_by: userName,
        }),
      });
      resetForm();
      await load();
    } catch (error) {
      ui.submitting = false;
      ui.formError = error.message;
      rerender();
    }
  }

  function bind() {
    root.querySelector("[data-chk-export-toggle]")?.addEventListener("click", () => {
      ui.exportOpen = !ui.exportOpen;
      rerender();
    });
    root.querySelector("[data-chk-from]")?.addEventListener("change", (event) => {
      ui.exportFrom = event.target.value;
    });
    root.querySelector("[data-chk-to]")?.addEventListener("change", (event) => {
      ui.exportTo = event.target.value;
    });
    root.querySelector("[data-chk-export]")?.addEventListener("click", async () => {
      if (ui.exporting) return;
      ui.exporting = true;
      ui.exportStatus = "Menyiapkan...";
      rerender();
      try {
        const { blob, count } = await downloadChecklistExcel({
          apiRequest,
          from: ui.exportFrom || ui.date,
          to: ui.exportTo || ui.exportFrom || ui.date,
          onProgress: (text) => {
            ui.exportStatus = text;
            const button = root.querySelector("[data-chk-export]");
            if (button) button.textContent = text;
          },
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `laporan-checklist-${ui.exportFrom}_${ui.exportTo}.xlsx`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        ui.error = "";
        window.alert(`Laporan diunduh (${count} catatan).`);
      } catch (error) {
        window.alert(`Unduh laporan gagal: ${error.message}`);
      } finally {
        ui.exporting = false;
        ui.exportStatus = "";
        rerender();
      }
    });
    root.querySelector("[data-chk-date]")?.addEventListener("change", (event) => {
      ui.date = event.target.value || checklistDateKey();
      resetForm();
      ui.viewEntry = "";
      load();
    });
    root.querySelector("[data-chk-shift]")?.addEventListener("change", (event) => {
      ui.shift = event.target.value;
      resetForm();
      ui.viewEntry = "";
      rerender();
    });
    root.querySelectorAll("[data-chk-open]").forEach((button) => {
      button.addEventListener("click", () => {
        resetForm(button.dataset.chkOpen);
        rerender();
        root.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
    root.querySelectorAll("[data-chk-view]").forEach((button) => {
      button.addEventListener("click", () => {
        ui.viewEntry = button.dataset.chkView;
        rerender();
      });
    });
    root.querySelector("[data-chk-close-entry]")?.addEventListener("click", () => {
      ui.viewEntry = "";
      rerender();
    });
    root.querySelectorAll("[data-chk-cancel]").forEach((button) => button.addEventListener("click", () => {
      resetForm();
      rerender();
    }));
    root.querySelectorAll("[data-chk-choice]").forEach((button) => {
      button.addEventListener("click", () => {
        const form = checklistForm(ui.activeForm);
        const field = formFields(form).find((item) => item.key === button.dataset.chkChoice);
        ui.answers[field.key] = button.dataset.value;
        button.parentElement.querySelectorAll(".chk-opt").forEach((item) => item.classList.toggle("active", item === button));
        updateWarning(form, field);
      });
    });
    root.querySelectorAll("[data-chk-input]").forEach((input) => {
      input.addEventListener("input", () => {
        const form = checklistForm(ui.activeForm);
        const field = formFields(form).find((item) => item.key === input.dataset.chkInput);
        ui.answers[field.key] = input.value;
        updateWarning(form, field);
      });
    });
    root.querySelector("[data-chk-note]")?.addEventListener("input", (event) => {
      ui.note = event.target.value;
    });
    root.querySelectorAll("[data-chk-cam]").forEach((button) => {
      button.addEventListener("click", async () => {
        const key = button.dataset.chkCam;
        const slot = checklistForm(ui.activeForm)?.slots.find((item) => item.key === key);
        const photo = await captureFromCamera(slot?.label || "Foto bukti");
        if (photo === null) {
          // Kamera langsung tidak tersedia (mis. bukan HTTPS): pakai kamera bawaan HP.
          root.querySelector(`[data-chk-photo="${key}"]`)?.click();
          return;
        }
        if (photo) {
          ui.photos[key] = photo;
          ui.formError = "";
          rerender();
        }
      });
    });
    root.querySelectorAll("[data-chk-photo]").forEach((input) => {
      input.addEventListener("change", async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
          ui.photos[input.dataset.chkPhoto] = await readFileAsPhoto(file);
          ui.formError = "";
        } catch (error) {
          ui.formError = error.message;
        }
        rerender();
      });
    });
    root.querySelector("[data-chk-submit]")?.addEventListener("click", submit);
    root.querySelectorAll("[data-chk-delete]").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!window.confirm("Hapus catatan checklist ini?")) return;
        try {
          await apiRequest(`/checklists/${encodeURIComponent(button.dataset.chkDelete)}`, { method: "DELETE" });
          ui.viewEntry = "";
          await load();
        } catch (error) {
          ui.error = error.message;
          rerender();
        }
      });
    });
  }

  function updateWarning(form, field) {
    const target = root.querySelector(`[data-chk-warn="${field.key}"]`);
    if (target) target.textContent = liveFieldWarning(form, field, ui.answers[field.key], ui.lastReadings);
  }

  rerender();
  if (Date.now() - ui.loadedAt > 20000) load();
}
