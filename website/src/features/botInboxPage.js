import { ticketChatName, ticketPhotoUrls, ticketReporterName } from "./botPage.js";
import { isTicketVideoUrl } from "./botTicketReport.js";
import { renderPublicNav } from "./publicNav.js";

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
  return Number(source?.[key] || 0);
}

function renderTicketCard(ticket, ui) {
  const { chip, escapeHtml } = ui;
  const photos = ticketPhotoUrls(ticket);
  const ticketId = ticket.ticket_id || "-";
  const inline = [
    ["person", ticketReporterName(ticket)],
    ["groups", ticketChatName(ticket)],
    ["engineering", ticket.pic],
    ["schedule", formatDateTime(ticket.created_at)],
  ].filter(([, value]) => value && value !== "-");
  return `
    <article class="ticket-card">
      <div class="ticket-card-head">
        <strong class="ticket-card-id">${escapeHtml(ticketId)}</strong>
        <span class="ticket-card-chips">
          ${chip(escapeHtml(ticket.type || "-"), TYPE_VARIANT[ticket.type] || "neutral")}
          ${chip(escapeHtml(ticket.status || "-"), STATUS_VARIANT[ticket.status] || "neutral")}
          ${chip(escapeHtml(ticket.priority || "-"), PRIORITY_VARIANT[ticket.priority] || "neutral")}
        </span>
      </div>
      <p class="ticket-card-content">${escapeHtml(ticket.content || "-")}</p>
      ${ticket.resolution ? `<p class="ticket-card-resolution"><b>Resolusi:</b> ${escapeHtml(ticket.resolution)}</p>` : ""}
      <p class="ticket-card-meta">${inline.map(([, value]) => `<span>${escapeHtml(String(value))}</span>`).join("")}</p>
      ${photos.length ? `
        <div class="ticket-card-photos" aria-label="Dokumentasi ${escapeHtml(ticketId)}">
          ${photos.map((photoUrl, index) => isTicketVideoUrl(photoUrl) ? `
            <video src="${escapeHtml(photoUrl)}" controls preload="none"></video>` : `
            <a href="${escapeHtml(photoUrl)}" target="_blank" rel="noopener noreferrer">
              <img src="${escapeHtml(photoUrl)}" alt="Dokumentasi ${index + 1} ticket ${escapeHtml(ticketId)}" loading="lazy" decoding="async">
            </a>`).join("")}
        </div>` : ""}
      <details class="ticket-card-more">
        <summary>Detail</summary>
        <dl class="bot-meta">
          <dt>Prioritas</dt><dd>${escapeHtml(ticket.priority || "-")}</dd>
          <dt>No. HP</dt><dd>${escapeHtml(ticket.reporter_phone || "-")}</dd>
          <dt>Diperbarui</dt><dd>${escapeHtml(formatDateTime(ticket.updated_at))}</dd>
          <dt>Diperbarui Oleh</dt><dd>${escapeHtml(ticket.updated_by || "-")}</dd>
          <dt>Ditutup</dt><dd>${escapeHtml(formatDateTime(ticket.closed_at))}</dd>
        </dl>
      </details>
    </article>`;
}

export function renderBotInboxPage({ state, ui }) {
  const { escapeHtml, icon } = ui;
  const inbox = state.botInbox || {};
  const stats = inbox.stats || {};
  const tickets = inbox.tickets || [];
  const type = inbox.type || "";
  const status = inbox.status || "";
  const query = inbox.query || "";
  const pagination = inbox.pagination || {};
  const page = Math.max(1, Number(pagination.page) || 1);
  const totalPages = Math.max(1, Number(pagination.totalPages) || 1);
  const total = Number(pagination.totalItems) || 0;
  const first = total ? (page - 1) * (Number(pagination.perPage) || 50) + 1 : 0;
  const last = total ? first + tickets.length - 1 : 0;
  const option = (value, label, current) => `<option value="${value}" ${current === value ? "selected" : ""}>${escapeHtml(label)}</option>`;

  return `
    <main class="landing-page min-h-screen bg-surface text-on-surface font-body">
      ${renderPublicNav({ active: "bot-inbox", ui })}

      <section class="bot-page-hero">
        <div>
          <span class="label">WhatsApp Engineering</span>
          <h1>Ticket Engineering</h1>
          <p>Keluhan, permintaan maintenance, dan laporan yang masuk melalui WhatsApp Engineering Group.</p>
        </div>
        <div class="bot-page-summary">
          <div><strong>${escapeHtml(String(stats.total ?? tickets.length))}</strong><span>Total</span></div>
          <div><strong>${escapeHtml(String(stats.open ?? 0))}</strong><span>Open</span></div>
          <div><strong>${escapeHtml(String(countOf(stats.byType, "COMPLAIN")))}</strong><span>Komplain</span></div>
          <div><strong>${escapeHtml(String(countOf(stats.byType, "MAINTENANCE")))}</strong><span>Maintenance</span></div>
          <div><strong>${escapeHtml(String(countOf(stats.byType, "REPORT")))}</strong><span>Laporan</span></div>
        </div>
      </section>

      <section class="bot-page-workspace">
        <form class="panel ticket-toolbar" data-bot-inbox-search-form>
          <input class="input" type="search" name="query" value="${escapeHtml(query)}" placeholder="Cari ID, isi, pelapor, grup, PIC" aria-label="Cari ticket">
          <select class="input" data-bot-inbox-type-select aria-label="Tipe">
            ${option("", "Semua tipe", type)}
            ${INBOX_TYPES.map((item) => option(item, item, type)).join("")}
          </select>
          <select class="input" data-bot-inbox-status-select aria-label="Status">
            ${option("", "Semua status", status)}
            ${INBOX_STATUSES.map((item) => option(item, item, status)).join("")}
          </select>
          <button class="btn-primary" type="submit">${icon("search")}Cari</button>
          <button class="btn-secondary" type="button" data-bot-inbox-refresh aria-label="Refresh">${icon("refresh")}</button>
        </form>
        <p class="helper-text">${first}-${last} dari ${total} ticket. Diperbarui: ${escapeHtml(formatDateTime(inbox.updatedAt))}</p>

        <div class="ticket-grid">
          ${inbox.busy ? `<div class="empty-state">${icon("hourglass_empty")}Memuat ticket...</div>`
            : inbox.error ? `<div class="empty-state">${icon("error")}Gagal memuat ticket: ${escapeHtml(inbox.error)}</div>`
              : tickets.length ? tickets.map((ticket) => renderTicketCard(ticket, ui)).join("")
                : `<div class="empty-state">${icon("search_off")}Belum ada ticket yang tersedia.</div>`}
        </div>
        <nav class="pagination-bar" aria-label="Pagination ticket">
          <span>Halaman ${page} dari ${totalPages}</span>
          <div class="flex flex-wrap gap-2">
            <button class="btn-secondary small" type="button" data-bot-inbox-page="${page - 1}" ${page <= 1 || inbox.busy ? "disabled" : ""}>${icon("chevron_left")}Sebelumnya</button>
            <button class="btn-secondary small" type="button" data-bot-inbox-page="${page + 1}" ${page >= totalPages || inbox.busy ? "disabled" : ""}>Berikutnya${icon("chevron_right")}</button>
          </div>
        </nav>
      </section>
    </main>
  `;
}
