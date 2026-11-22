import { filterElectricityRooms } from "./electricity.js";

export function renderElectricityPage({ state, ui, plannerHtml = "" }) {
  const { brandLogo, chip, escapeHtml, icon } = ui;
  const query = String(state.electricityQuery || "").trim();
  const results = query ? filterElectricityRooms(state.electricityRooms, query) : [];
  return `
    <main class="landing-page electricity-page min-h-screen bg-surface text-on-surface font-body">
      <nav class="landing-nav">
        <div class="mx-auto flex h-16 max-w-container-max items-center justify-between px-6 lg:px-10">
          <button class="brand-wordmark" data-view="landing">${brandLogo()}<span>engineeringTus</span></button>
          <div class="landing-nav-links compact-links">
            <button class="nav-link" data-view="landing">Home</button>
            <button class="nav-link active" data-view="electricity">Electricity</button>
            <button class="nav-link" data-view="tus-database">Database TUS</button>
          </div>
          <button class="btn-primary" data-login>${icon("login")}Admin Login</button>
        </div>
      </nav>
      <section class="electricity-hero">
        <div class="electricity-hero-copy">
          <p class="label">Electricity Room Lookup</p>
          <h1>Informasi listrik per room</h1>
          <p>Gunakan pencarian untuk melihat nomor meter, lokasi KWH, lokasi panel ATS, dan sisa KWH room.</p>
        </div>
        <form class="electricity-search" data-electricity-search>
          <label class="field-label">Cari Room
            <input class="input" name="query" value="${escapeHtml(state.electricityQuery || "")}" placeholder="Contoh: D107, A207, 1509, 86261269285">
          </label>
          <button class="btn-primary" type="submit">${icon("search")}Cari</button>
        </form>
      </section>
      ${state.electricityLoadError ? `<div class="empty-state">${icon("error")}Gagal memuat data PocketBase: ${escapeHtml(state.electricityLoadError)}</div>` : ""}
      <section class="electricity-workspace">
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
              <div class="electricity-card-head">
                <div>
                  <p class="label">Nama Room</p>
                  <h2>${escapeHtml(item.room_name || "-")}</h2>
                  <p class="panel-subtle">Nama room denah: ${escapeHtml(item.denah_room_name || "-")}</p>
                </div>
                ${chip(item.remaining_kwh, "ok")}
              </div>
              <dl class="electricity-meta">
                <dt>Nama Room Denah</dt><dd>${escapeHtml(item.denah_room_name || "-")}</dd>
                <dt>Nomor Meter Room</dt>
                <dd class="electricity-meter-value">
                  <code>${escapeHtml(item.meter_number || "-")}</code>
                  ${item.meter_number ? `<button class="icon-btn" type="button" data-electricity-copy-meter="${escapeHtml(item.meter_number)}" title="Copy nomor KWH" aria-label="Copy nomor KWH">${icon("content_copy")}</button>` : ""}
                </dd>
                <dt>Lokasi KWH</dt><dd>${escapeHtml(item.kwh_location)}</dd>
                <dt>Lokasi Panel ATS</dt><dd>${escapeHtml(item.ats_location)}</dd>
                <dt>Sisa KWH</dt><dd>${escapeHtml(item.remaining_kwh)}</dd>
              </dl>
              <div class="electricity-condition">
                <p class="label">Kondisi Room</p>
                <p>${escapeHtml(item.condition)}</p>
              </div>
            </article>
          `).join("") : `<div class="empty-state">${icon("search_off")}Room tidak ditemukan.</div>`}
        </div>
        ${plannerHtml ? `<aside class="electricity-tools">${plannerHtml}</aside>` : ""}
      </section>
    </main>
  `;
}
