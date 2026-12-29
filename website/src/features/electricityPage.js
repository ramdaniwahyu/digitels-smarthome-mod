import { filterElectricityRooms } from "./electricity.js";
import { renderPublicNav } from "./publicNav.js";

import { renderTokenPublicSection, renderTokenPublicSummary } from "./tokenPublicPage.js";

export function renderElectricityPage({ state, ui, plannerHtml = "" }) {
  const { escapeHtml, icon } = ui;
  const mode = ["room", "token", "kwh"].includes(state.electricitySearchMode) ? state.electricitySearchMode : "room";
  const drafts = state.electricitySearchDrafts || {};
  const searchValue = drafts[mode] ?? (mode === "room" ? state.electricityQuery : mode === "token" ? state.tokenPublic?.query : state.electricityKwhInput) ?? "";
  const placeholder = mode === "token" ? "Ruangan, keperluan, atau pengirim" : mode === "kwh" ? "Nama room atau denah, contoh: D107 A207 1509" : "Nama room, denah, atau nomor meter";
  const query = String(state.electricityQuery || "").trim();
  const results = query ? filterElectricityRooms(state.electricityRooms, query) : [];
  return `
    <main class="landing-page electricity-page min-h-screen bg-surface text-on-surface font-body">
      ${renderPublicNav({ active: "electricity", ui })}
      <section class="electricity-hero">
        <div class="electricity-hero-copy">
          <p class="label">Electricity</p>
          <h1>Informasi Listrik</h1>
          <p>Ringkasan token, data ruangan, dan pendataan KWH.</p>
        </div>
        <div class="electricity-overview" aria-label="Ringkasan token">
          ${renderTokenPublicSummary({ state, ui })}
        </div>
        <form class="electricity-search" data-electricity-search>
          <label class="field-label">Jenis data
            <select class="input" name="type" data-electricity-search-type>
              <option value="room" ${mode === "room" ? "selected" : ""}>Data Ruangan</option>
              <option value="token" ${mode === "token" ? "selected" : ""}>Data Token</option>
              <option value="kwh" ${mode === "kwh" ? "selected" : ""}>Pendataan KWH</option>
            </select>
          </label>
          <label class="field-label">${mode === "kwh" ? "Daftar room" : "Pencarian"}
            ${mode === "kwh"
              ? `<textarea class="input" name="query" rows="2" placeholder="${escapeHtml(placeholder)}">${escapeHtml(searchValue)}</textarea>`
              : `<input class="input" type="search" name="query" value="${escapeHtml(searchValue)}" placeholder="${escapeHtml(placeholder)}">`}
          </label>
          <button class="btn-primary" type="submit">${icon(mode === "kwh" ? "view_list" : "search")}${mode === "kwh" ? "Generate" : "Cari"}</button>
          ${mode === "kwh" ? `<p class="helper-text electricity-search-help">Pisahkan room dengan spasi, koma, atau baris baru. Gunakan nama room atau denah.</p>` : ""}
        </form>
      </section>
      <section class="electricity-workspace">
        ${state.electricityLoadError ? `<div class="empty-state">${icon("error")}Gagal memuat data PocketBase: ${escapeHtml(state.electricityLoadError)}</div>` : ""}
        ${mode === "room" ? `
        <div class="electricity-main">
        <div class="electricity-results" id="electricity-results">
          ${query ? `
            <div class="electricity-search-summary">
              <div>
                <p class="label">Hasil Pencarian</p>
                <strong>${results.length} room ditemukan untuk "${escapeHtml(query)}"</strong>
              </div>
              <button class="btn-secondary" type="button" data-electricity-clear>${icon("close")}Reset</button>
            </div>
          ` : ""}
          ${!state.electricityLoadError && !state.electricityRooms.length ? `<div class="empty-state">${icon("search_off")}Belum ada data electricity di PocketBase.</div>` : !query ? `<div class="empty-state">${icon("search")}Masukkan nama room, kode denah, atau nomor meter untuk melihat data electricity.</div>` : results.length ? results.map((item) => `
            <article class="electricity-card">
              <div class="electricity-card-top">
                <h2>${escapeHtml(item.room_name || "-")}</h2>
                <div class="electricity-tags">
                  ${item.denah_room_name ? `<span class="electricity-tag">Denah ${escapeHtml(item.denah_room_name)}</span>` : ""}
                  ${item.unit_type ? `<span class="electricity-tag">${escapeHtml(item.unit_type)}</span>` : ""}
                  ${item.floor ? `<span class="electricity-tag">${escapeHtml(item.floor)}</span>` : ""}
                </div>
                ${item.remaining_kwh ? `<span class="electricity-remaining">${escapeHtml(item.remaining_kwh)} <small>kWh</small></span>` : ""}
              </div>
              <dl class="electricity-facts">
                <div class="electricity-fact electricity-fact-meter">
                  <dt>No. Meter</dt>
                  <dd><code>${escapeHtml(item.meter_number || "-")}</code>${item.meter_number ? `<button class="icon-btn" type="button" data-electricity-copy-meter="${escapeHtml(item.meter_number)}" title="Copy nomor KWH" aria-label="Copy nomor KWH">${icon("content_copy")}</button>` : ""}</dd>
                </div>
                <div class="electricity-fact"><dt>Lokasi KWH</dt><dd>${escapeHtml(item.kwh_location || "-")}</dd></div>
                <div class="electricity-fact"><dt>Panel ATS</dt><dd>${escapeHtml(item.ats_location || "-")}</dd></div>
              </dl>
              ${item.condition ? `<p class="electricity-note">${escapeHtml(item.condition)}</p>` : ""}
            </article>
          `).join("") : `<div class="empty-state">${icon("search_off")}Room tidak ditemukan.</div>`}
        </div>
        </div>
        ` : mode === "kwh" ? plannerHtml : `
          <div class="electricity-token-block">
            ${renderTokenPublicSection({ state, ui, showSummary: false, showSearch: false })}
          </div>
        `}
      </section>
    </main>
  `;
}
