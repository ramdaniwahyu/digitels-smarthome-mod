import {
  normalizeBotSearchText,
  ticketChatName,
  ticketPhotoUrls,
  ticketReporterName,
} from "./botPage.js";

const INBOX_TYPES = ["COMPLAIN", "MAINTENANCE", "REPORT"];
const INBOX_STATUSES = ["BARU", "DIKERJAKAN", "MENUNGGU", "SELESAI", "DIBATALKAN"];

const TYPE_VARIANT = {
  COMPLAIN: "bad",
  MAINTENANCE: "warn",
  REPORT: "neutral",
};

const STATUS_VARIANT = {
  BARU: "neutral",
  DIKERJAKAN: "warn",
  MENUNGGU: "warn",
  SELESAI: "ok",
  DIBATALKAN: "bad",
};

const PRIORITY_VARIANT = {
  RENDAH: "ok",
  NORMAL: "neutral",
  TINGGI: "bad",
};

function pad2(value) {
  return String(value).padStart(2, "0");
}

function formatDateTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function countOf(source, key) {
  const bucket = source && typeof source[key] === "object" ? source[key] : {};
  return Number(bucket[key] || 0);
}

function filterInboxTickets(tickets, type, status, query) {
  const terms = normalizeBotSearchText(query).split(/\s+/).filter(Boolean);
  return (tickets || []).filter((ticket) => {
    if (type && ticket.type !== type) return false;
    if (status && ticket.status !== status) return false;
    const haystack = normalizeBotSearchText([
      ticket.ticket_id,
      ticket.content,
      ticket.updates,
      ticket.status,
      ticket.type,
      ticket.priority,
      ticket.reporter,
      ticket.reporter_phone,
      ticket.group_name,
      ticket.group_id,
      ticket.pic,
      ticket.resolution,
    ].join(" "));
    return terms.every((term) => haystack.includes(term));
  });
}

export function renderBotInboxPage({ state, ui }) {
  const { brandLogo, escapeHtml, icon, chip } = ui;
  const inbox = state.botInbox || {};
  const stats = inbox.stats || {};
  const tickets = inbox.tickets || [];
  const type = inbox.type || "";
  const status = inbox.status || "";
  const query = inbox.query || "";
  const visible = filterInboxTickets(tickets, type, status, query);

  return `
    <main class="landing-page min-h-screen bg-surface text-on-surface font-body">
      <nav class="landing-nav">
        <div class="mx-auto flex h-16 max-w-container-max items-center justify-between px-6 lg:px-10">
          <button class="brand-wordmark" data-view="landing">${brandLogo()}<span>engineeringTus</span></button>
          <div class="landing-nav-links compact-links">
            <button class="nav-link" data-view="landing">Home</button>
            <button class="nav-link" data-view="electricity">Electricity</button>
            <button class="nav-link" data-view="tus-database">Database</button>
            <button class="nav-link active" data-view="bot-inbox">Data Masuk</button>
          </div>
          <button class="btn-primary" data-login>${icon("login")}Admin Login</button>
        </div>
      </nav>

      <section class="bot-page-hero">
        <div>
          <span class="label">WhatsApp Engineering</span>
          <h1>Data Masuk Engineering</h1>
          <p>Daftar keluhan, permintaan maintenance, dan laporan yang masuk melalui WhatsApp Engineering Group.</p>
        </div>
        <div class="bot-page-summary">
          <div><strong>${escapeHtml(String(stats.total ?? tickets.length))}</strong><span>Total Data</span></div>
          <div><strong>${escapeHtml(String(stats.open ?? 0))}</strong><span>Open</span></div>
          <div><strong>${escapeHtml(String(countOf(stats.byType, "COMPLAIN")))}</strong><span>Komplain</span></div>
          <div><strong>${escapeHtml(String(countOf(stats.byType, "MAINTENANCE")))}</strong><span>Maintenance</span></div>
          <div><strong>${escapeHtml(String(countOf(stats.byType, "REPORT")))}</strong><span>Laporan</span></div>
        </div>
      </section>

      <section class="bot-page-workspace">
        <div class="panel bot-filters">
          <div class="bot-filter-row">
            <button class="bot-filter-btn ${type ? "" : "active"}" type="button" data-bot-inbox-type="">Semua Tipe</button>
            ${INBOX_TYPES.map(
              (item) => `<button class="bot-filter-btn ${type === item ? "active" : ""}" type="button" data-bot-inbox-type="${item}">${escapeHtml(item)}</button>`,
            ).join("")}
          </div>
          <div class="bot-filter-row mt-2">
            <button class="bot-filter-btn ${status ? "" : "active"}" type="button" data-bot-inbox-status="">Semua Status</button>
            ${INBOX_STATUSES.map(
              (item) => `<button class="bot-filter-btn ${status === item ? "active" : ""}" type="button" data-bot-inbox-status="${item}">${escapeHtml(item)}</button>`,
            ).join("")}
          </div>
          <form class="bot-search-form mt-3" data-bot-inbox-search-form>
            <label class="field-label">Cari Data
              <input class="input" type="search" name="query" value="${escapeHtml(query)}" placeholder="ID, isi, pelapor, grup, no. HP, PIC">
            </label>
            <button class="btn-primary" type="submit">${icon("search")}Cari</button>
            <button class="btn-secondary" type="button" data-bot-inbox-refresh>${icon("refresh")}Refresh</button>
          </form>
          <p class="helper-text">${escapeHtml(String(visible.length))} data ditampilkan. Diperbarui: ${escapeHtml(formatDateTime(inbox.updatedAt))}</p>
        </div>

        ${
          visible.length
            ? visible
                .map(
                  (ticket) => `
          <article class="panel">
                    ${ticketPhotoUrls(ticket).length ? `
                    <div class="bot-inbox-photo-grid" aria-label="Dokumentasi ${escapeHtml(ticket.ticket_id || "")}">
                      ${ticketPhotoUrls(ticket).map((photoUrl, index) => `
                        <a class="bot-inbox-photo" href="${escapeHtml(photoUrl)}" target="_blank" rel="noopener noreferrer">
                          <img src="${escapeHtml(photoUrl)}" alt="Dokumentasi ${index + 1} ticket ${escapeHtml(ticket.ticket_id || "")}" loading="lazy" decoding="async">
                        </a>
                      `).join("")}
                    </div>` : ""}
            <div class="panel-head">
              <div>
                <p class="label">${escapeHtml(ticket.ticket_id || "-")}</p>
                <h2>${escapeHtml(ticket.ticket_id || "Data")}</h2>
              </div>
              <div class="flex flex-wrap gap-2">
                ${chip(escapeHtml(ticket.type || "-"), TYPE_VARIANT[ticket.type] || "neutral")}
                ${chip(escapeHtml(ticket.status || "-"), STATUS_VARIANT[ticket.status] || "neutral")}
                ${chip(escapeHtml(ticket.priority || "-"), PRIORITY_VARIANT[ticket.priority] || "neutral")}
              </div>
            </div>
            <p class="text-sm">${escapeHtml(ticket.content || "-")}</p>
            <dl class="bot-meta mt-3">
              <dt>Ticket ID</dt><dd>${escapeHtml(ticket.ticket_id || "-")}</dd>
              <dt>Tipe</dt><dd>${escapeHtml(ticket.type || "-")}</dd>
              <dt>Status</dt><dd>${escapeHtml(ticket.status || "-")}</dd>
              <dt>Prioritas</dt><dd>${escapeHtml(ticket.priority || "-")}</dd>
              <dt>Isi</dt><dd>${escapeHtml(ticket.content || "-")}</dd>
              <dt>Pelapor</dt><dd>${escapeHtml(ticketReporterName(ticket))}</dd>
              <dt>No. HP</dt><dd>${escapeHtml(ticket.reporter_phone || "-")}</dd>
              <dt>Grup</dt><dd>${escapeHtml(ticketChatName(ticket))}</dd>
              <dt>PIC</dt><dd>${escapeHtml(ticket.pic || "-")}</dd>
              <dt>Dibuat</dt><dd>${escapeHtml(formatDateTime(ticket.created_at))}</dd>
              <dt>Diperbarui</dt><dd>${escapeHtml(formatDateTime(ticket.updated_at))}</dd>
              <dt>Resolusi</dt><dd>${escapeHtml(ticket.resolution || "-")}</dd>
              <dt>Ditutup</dt><dd>${escapeHtml(formatDateTime(ticket.closed_at))}</dd>
              <dt>Diperbarui Oleh</dt><dd>${escapeHtml(ticket.updated_by || "-")}</dd>
            </dl>
          </article>`,
                )
                .join("")
            : `<div class="empty-state">${icon("search_off")}Belum ada data masuk yang tersedia.</div>`
        }
      </section>
    </main>
  `;
}
