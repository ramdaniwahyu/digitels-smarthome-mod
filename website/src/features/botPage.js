import { isTicketVideoUrl } from "./botTicketReport.js";

const TICKET_STATUSES = ["BARU", "DIKERJAKAN", "MENUNGGU", "SELESAI", "DIBATALKAN"];
const TICKET_TYPES = ["COMPLAIN", "MAINTENANCE", "REPORT"];

const BOT_TABS = [
  ["dashboard", "Dashboard", "dashboard"],
  ["tickets", "Tickets", "confirmation_number"],
  ["history", "Riwayat Ticket", "history"],
  ["tokens", "Token", "payments"],
  ["groups", "Grup", "groups"],
  ["schedules", "Jadwal", "event_repeat"],
  ["settings", "Pengaturan", "settings"],
  ["logs", "Log", "receipt_long"],
];

const SCHEDULE_FREQUENCIES = [
  ["DAILY", "Harian"],
  ["WEEKLY", "Mingguan"],
  ["MONTHLY", "Bulanan"],
  ["QUARTERLY", "3 bulanan"],
  ["SEMIANNUAL", "6 bulanan"],
  ["ANNUAL", "Tahunan"],
];
const SCHEDULE_WEEKDAYS = [
  [1, "Senin"],
  [2, "Selasa"],
  [3, "Rabu"],
  [4, "Kamis"],
  [5, "Jumat"],
  [6, "Sabtu"],
  [7, "Minggu"],
];

function scheduleDateTimeInputValue(date) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Makassar",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date).replace(" ", "T");
}

function formatScheduleDate(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "-";
  return `${new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Makassar",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date)} WITA`;
}

const BOT_STATE_VARIANT = {
  READY: "ok",
  AUTHENTICATED: "warn",
  CONNECTING: "warn",
  SCANNING: "warn",
  AUTH_REQUIRED: "warn",
  FAILED: "bad",
  UNAVAILABLE: "bad",
  DISCONNECTED: "bad",
};

const BOT_STATE_LABEL = {
  READY: "Terhubung",
  CONNECTING: "Menghubungkan",
  SCANNING: "Menyiapkan sesi",
  AUTH_REQUIRED: "Menunggu scan QR",
  AUTHENTICATED: "Autentikasi berhasil",
  DISCONNECTED: "Terputus",
  FAILED: "Gagal",
  UNAVAILABLE: "Layanan tidak tersedia",
};

const BOT_STATE_HELP = {
  READY: "WhatsApp sudah terhubung dan bot siap menerima pesan.",
  CONNECTING: "Bot sedang menghubungi WhatsApp. QR akan muncul bila perlu pairing.",
  SCANNING: "WhatsApp sedang menyiapkan sesi perangkat tertaut.",
  AUTH_REQUIRED: "Pindai QR dengan WhatsApp di HP untuk menautkan perangkat.",
  AUTHENTICATED: "Perangkat berhasil dipasangkan; menunggu WhatsApp siap.",
  DISCONNECTED: "Sesi WhatsApp sedang tidak aktif.",
  FAILED: "Koneksi gagal. Coba hubungkan ulang atau logout untuk pairing baru.",
  UNAVAILABLE: "Service bot atau modul WhatsApp tidak tersedia.",
};

const TICKET_STATUS_VARIANT = {
  BARU: "neutral",
  DIKERJAKAN: "warn",
  MENUNGGU: "warn",
  SELESAI: "ok",
  DIBATALKAN: "bad",
};

const TICKET_TYPE_VARIANT = {
  COMPLAIN: "bad",
  MAINTENANCE: "warn",
  REPORT: "neutral",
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

function formatRupiah(value) {
  const amount = Number(value) || 0;
  return `Rp${new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(Math.round(amount))}`;
}

function botStatePresentation(status = {}) {
  const stateName = status.state || "DISCONNECTED";
  return {
    stateName,
    stateVariant: BOT_STATE_VARIANT[stateName] || "neutral",
    stateLabel: BOT_STATE_LABEL[stateName] || stateName,
    isDown: stateName === "DISCONNECTED" || stateName === "UNAVAILABLE",
    isReady: stateName === "READY",
    isConnecting: ["CONNECTING", "SCANNING", "AUTH_REQUIRED", "AUTHENTICATED"].includes(stateName),
    isUnavailable: stateName === "UNAVAILABLE",
  };
}

export function renderBotStatusBadge(status, ui) {
  const { escapeHtml, chip } = ui;
  const { stateName, stateVariant, stateLabel } = botStatePresentation(status);
  return chip(escapeHtml(stateLabel || stateName), stateVariant);
}

export function renderBotConnectionInfo(status = {}, ui) {
  const { escapeHtml } = ui;
  const { stateName } = botStatePresentation(status);
  return `<p class="panel-subtle">whatsapp-web.js · ${escapeHtml(BOT_STATE_HELP[stateName] || "")}</p>`;
}

export function renderBotConnectionError(status = {}, ui) {
  const { escapeHtml } = ui;
  return status.last_error
    ? `<div class="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">${escapeHtml(status.last_error)}</div>`
    : "";
}

export function renderBotConnectionDetails(status = {}, ui) {
  const { escapeHtml } = ui;
  const { stateLabel } = botStatePresentation(status);
  return `
    <dl class="bot-meta">
      <dt>Status</dt><dd>${escapeHtml(stateLabel)}</dd>
      <dt>Nomor HP</dt><dd>${escapeHtml(status.phone || "-")}</dd>
      <dt>Push Name</dt><dd>${escapeHtml(status.push_name || "-")}</dd>
      <dt>Terhubung</dt><dd>${escapeHtml(formatDateTime(status.connected_at))}</dd>
      <dt>Pesan Terakhir</dt><dd>${escapeHtml(formatDateTime(status.last_message_at))}</dd>
      <dt>Pesan Diterima</dt><dd>${escapeHtml(String(status.received_count ?? 0))}</dd>
      <dt>Modul Bot</dt><dd>${status.module_available ? "Tersedia" : "Tidak tersedia"}</dd>
    </dl>
  `;
}

export function renderBotConnectionProgress(status = {}, ui) {
  const { escapeHtml, icon } = ui;
  const { stateName, isConnecting } = botStatePresentation(status);

  if (stateName === "AUTH_REQUIRED") {
    return `
      <section class="panel" aria-live="polite">
        <div class="panel-head">
          <div>
            <p class="label">Pairing WhatsApp</p>
            <h2>Tautkan WhatsApp dari HP</h2>
            <p class="panel-subtle">WhatsApp di HP → Perangkat tertaut → Tautkan perangkat → pindai QR ini.</p>
          </div>
        </div>
        ${
          status.qr
            ? `<img src="${escapeHtml(status.qr)}" alt="QR pairing WhatsApp" class="bot-qr-image">
               <p class="panel-subtle mt-3 text-center">QR akan diperbarui otomatis jika kedaluwarsa.</p>`
            : `<div class="empty-state" role="status">${icon("hourglass_top")}Menyiapkan kode QR... halaman ini akan memperbarui otomatis.</div>`
        }
      </section>
    `;
  }

  return isConnecting
    ? `<section class="panel" aria-live="polite"><p class="panel-subtle">${icon("sync")} ${escapeHtml(BOT_STATE_HELP[stateName] || "")}</p></section>`
    : "";
}

export function normalizeBotSearchText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function matchesBotGroupSearch(text, query) {
  const haystack = normalizeBotSearchText(text);
  return normalizeBotSearchText(query).split(/\s+/).filter(Boolean).every((term) => haystack.includes(term));
}

function ticketSearchText(ticket) {
  return normalizeBotSearchText([
    ticket.ticket_id,
    ticket.type,
    ticket.status,
    ticket.priority,
    ticket.content,
    ticket.updates,
    ticket.reporter,
    ticket.reporter_phone,
    ticket.group_name,
    ticket.group_id,
    ticket.pic,
    ticket.resolution,
    ticket.updated_by,
  ].join(" "));
}

function ticketMatches(ticket, query, statusFilter, typeFilter) {
  if (statusFilter && ticket.status !== statusFilter) return false;
  if (typeFilter && ticket.type !== typeFilter) return false;
  const terms = normalizeBotSearchText(query).split(/\s+/).filter(Boolean);
  const haystack = ticketSearchText(ticket);
  return terms.every((term) => haystack.includes(term));
}

function filterTickets(tickets, query, statusFilter, typeFilter) {
  return (tickets || []).filter((ticket) => {
    return ticketMatches(ticket, query, statusFilter, typeFilter);
  });
}

function readableName(value, fallback) {
  const name = String(value || "").replace(/\s+/g, " ").trim();
  if (!name || /^(unknown|undefined|null)$/i.test(name)) return fallback;
  if (/^[+\d\s().-]+$/.test(name) || /^\d+@(c|g)\.us$/i.test(name)) return fallback;
  return name;
}

export function ticketReporterName(ticket) {
  return readableName(ticket.reporter, "Nama WhatsApp tidak tersedia");
}

export function ticketChatName(ticket) {
  const isGroup = String(ticket.group_id || "").endsWith("@g.us");
  return readableName(ticket.group_name, isGroup ? "Nama grup tidak tersedia" : "Chat pribadi");
}

export function ticketPhotoUrls(ticket) {
  const urls = Array.isArray(ticket.photo_urls) ? ticket.photo_urls : [];
  const uniqueUrls = [...new Set(urls.filter((url) => typeof url === "string" && url.trim()).map((url) => url.trim()))];
  if (uniqueUrls.length) return uniqueUrls;
  return typeof ticket.photo_url === "string" && ticket.photo_url.trim() ? [ticket.photo_url.trim()] : [];
}

function ticketPreview(content, maxLength = 120) {
  const text = String(content || "").replace(/\s+/g, " ").trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text || "-";
}

function renderStatTile(label, value, iconName, ui) {
  const { escapeHtml, icon } = ui;
  return `
    <article class="metric-card">
      <div class="bot-token-stat-label">${icon(iconName)}<span>${escapeHtml(label)}</span></div>
      <strong>${escapeHtml(String(value ?? 0))}</strong>
    </article>
  `;
}

export function renderBotPage({ state, ui }) {
  const { escapeHtml, icon, chip } = ui;
  const bot = state.bot || {};
  const status = bot.status || {};
  const stats = bot.stats || {};
  const settings = bot.settings || {};
  const tickets = bot.tickets || [];
  const ticketPagination = bot.ticketPagination || {};
  const ticketPage = Math.max(1, Number(ticketPagination.page) || 1);
  const ticketPerPage = Math.max(1, Number(ticketPagination.perPage) || 10);
  const ticketTotalPages = Math.max(1, Number(ticketPagination.totalPages) || 1);
  const ticketTotal = Math.max(0, Number(ticketPagination.totalItems ?? tickets.length) || 0);
  const firstTicket = ticketTotal ? (ticketPage - 1) * ticketPerPage + 1 : 0;
  const lastTicket = Math.min(ticketPage * ticketPerPage, ticketTotal);
  const logs = bot.logs || [];
  const tab = bot.tab || "dashboard";
  const query = bot.query || "";
  const statusFilter = bot.statusFilter || "";
  const typeFilter = bot.typeFilter || "";
  const isAdmin = state.currentUser?.role === "admin";
  const selectedTicketIds = new Set(Array.isArray(bot.selectedTicketIds) ? bot.selectedTicketIds : []);
  const sendForm = bot.sendForm || {};
  const schedules = Array.isArray(bot.schedules) ? bot.schedules : [];
  const scheduleRuns = Array.isArray(bot.scheduleRuns) ? bot.scheduleRuns : [];
  const openScheduleRuns = scheduleRuns
    .filter((run) => run.status === "CREATED" && run.completion !== "DONE" && run.completion !== "CANCELLED")
    .sort((left, right) => String(left.due_at || left.scheduled_for).localeCompare(String(right.due_at || right.scheduled_for)));
  const tokenPurchases = Array.isArray(bot.tokenPurchases) ? bot.tokenPurchases : [];
  const tokenPurchasePagination = bot.tokenPurchasePagination || {};
  const tokenPurchasePage = Math.max(1, Number(tokenPurchasePagination.page) || 1);
  const tokenPurchasePerPage = Math.max(1, Number(tokenPurchasePagination.perPage) || 10);
  const tokenPurchaseTotalPages = Math.max(1, Number(tokenPurchasePagination.totalPages) || 1);
  const tokenPurchaseTotal = Math.max(0, Number(tokenPurchasePagination.totalItems ?? tokenPurchases.length) || 0);
  const firstTokenPurchase = tokenPurchaseTotal ? (tokenPurchasePage - 1) * tokenPurchasePerPage + 1 : 0;
  const lastTokenPurchase = Math.min(tokenPurchasePage * tokenPurchasePerPage, tokenPurchaseTotal);
  const tokenPurchaseSummary = bot.tokenPurchaseSummary || {};
  const tokenPurchaseQuery = bot.tokenPurchaseQuery || "";
  const tokenPurchaseDraft = bot.tokenPurchaseDraft;
  const tokenBalance = bot.tokenBalance || { balance: null, updated_at: "" };
  const tokenBalanceDraft = bot.tokenBalanceDraft === null || bot.tokenBalanceDraft === undefined
    ? (tokenBalance.balance ?? "")
    : bot.tokenBalanceDraft;
  const tokenBalanceLowThreshold = Number(tokenBalance.low_balance_threshold) || 2_000_000;
  const hasTokenBalance = tokenBalance.balance !== null && tokenBalance.balance !== undefined;
  const tokenBalanceIsLow = hasTokenBalance && Number(tokenBalance.balance) < tokenBalanceLowThreshold;
  const tokenAlert = bot.tokenAlert || null;
  const contactQuery = String(bot.contactQuery || "");
  const selectedContactIds = new Set((tokenAlert?.recipients || []).map((recipient) => recipient.id));
  const contactNeedle = contactQuery.trim().toLowerCase();
  const visibleContacts = (bot.contacts || [])
    .filter((contact) => !selectedContactIds.has(contact.id))
    .filter((contact) => !contactNeedle || `${contact.name} ${contact.number}`.toLowerCase().includes(contactNeedle))
    .slice(0, 50);
  const tokenSenderIds = new Set(
    Array.isArray(bot.tokenSenderDraft)
      ? bot.tokenSenderDraft
      : (Array.isArray(settings.allowedTokenSenderIds) ? settings.allowedTokenSenderIds : []),
  );
  const tokenContacts = Array.isArray(bot.contacts) ? bot.contacts : [];
  const tokenContactIds = new Set(tokenContacts.map((contact) => contact.id));
  const tokenMissingContacts = [...tokenSenderIds].filter((id) => !tokenContactIds.has(id));
  const googleNestIp = String(settings.googleNestIp || "").trim();
  const googleNestDevices = Array.isArray(bot.googleNestDevices) ? bot.googleNestDevices : [];
  const googleNestScanError = String(bot.googleNestScanError || "");
  const googleNestScannedAt = String(bot.googleNestScannedAt || "");
  const scheduleGroups = Array.isArray(bot.scheduleGroups) ? bot.scheduleGroups : [];
  const whatsappGroups = Array.isArray(bot.whatsappGroups) ? bot.whatsappGroups : [];
  const allowedGroupIds = new Set(Array.isArray(bot.allowedGroupIds) ? bot.allowedGroupIds : []);
  const allowedGroupDraft = new Set(Array.isArray(bot.allowedGroupDraft) ? bot.allowedGroupDraft : allowedGroupIds);
  const groupQuery = String(bot.groupQuery || "");
  const missingAllowedIds = [...allowedGroupDraft].filter((id) => !whatsappGroups.some((group) => group.id === id));
  const checklistGroupIds = new Set(
    Array.isArray(bot.checklistGroupDraft)
      ? bot.checklistGroupDraft
      : (Array.isArray(settings.checklistReminderGroupIds) ? settings.checklistReminderGroupIds : []),
  );
  const checklistGroups = whatsappGroups.filter((group) => allowedGroupIds.has(group.id));
  const visibleChecklistIds = new Set(checklistGroups.map((group) => group.id));
  const missingChecklistIds = [...checklistGroupIds].filter((id) => !visibleChecklistIds.has(id));
  const visibleTab = isAdmin ? tab : ["groups", "schedules", "tokens", "history"].includes(tab) ? "dashboard" : tab;
  const scheduleMinimumStart = scheduleDateTimeInputValue(new Date(Date.now() + 60 * 60 * 1000));
  const defaultScheduleStart = scheduleDateTimeInputValue(new Date(Date.now() + 65 * 60 * 1000));

  const { isDown, isReady, isConnecting, isUnavailable } = botStatePresentation(status);
  const isBusy = Boolean(bot.busy);
  const visibleTickets = filterTickets(tickets, query, statusFilter, typeFilter);
  const selectedVisibleTicketCount = visibleTickets.filter((ticket) => selectedTicketIds.has(ticket.ticket_id)).length;
  const visibleLogs = logs
    .slice()
    .sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime())
    .slice(0, 200);

  const activeScheduleCount = schedules.filter((schedule) => schedule.active === true).length;
  const dashboardFeatures = [
    {
      tab: "tickets",
      title: "Tickets",
      icon: "confirmation_number",
      value: `${Number(stats.total) || 0}`,
      detail: `${Number(stats.open) || 0} masih terbuka`,
    },
    ...(isAdmin ? [
      {
        tab: "tokens",
        title: "Token",
        icon: "payments",
        value: `${Number(tokenPurchaseSummary.count) || 0} transaksi`,
        detail: `${formatRupiah(tokenPurchaseSummary.monthAmount)} pengeluaran bulan ini`,
      },
      {
        tab: "schedules",
        title: "Jadwal",
        icon: "event_repeat",
        value: `${activeScheduleCount} aktif`,
        detail: `${schedules.length} jadwal terdaftar`,
      },
      {
        tab: "groups",
        title: "Grup",
        icon: "groups",
        value: `${allowedGroupIds.size} diizinkan`,
        detail: `dari ${whatsappGroups.length} grup WhatsApp`,
      },
    ] : []),
  ];

  const connectionProgress = renderBotConnectionProgress(status, ui);

  const dashboardTab = `
    <div class="bot-overview" data-bot-dashboard-content>
      <section>
        <div class="bot-overview-heading">
          <div>
            <p class="label">Papan Informasi</p>
            <h2>Ringkasan Fitur Bot</h2>
            <p class="panel-subtle">Pantau tiket, pembelian token, jadwal maintenance, dan grup yang diizinkan.</p>
          </div>
        </div>
        <div class="bot-feature-grid">
          ${dashboardFeatures.map((feature) => `
            <button class="bot-feature-card" type="button" data-bot-tab="${feature.tab}">
              <span class="bot-feature-card-top"><span class="bot-feature-card-icon">${icon(feature.icon)}</span><span class="bot-feature-card-title">${escapeHtml(feature.title)}</span>${icon("arrow_outward")}</span>
              <strong>${escapeHtml(feature.value)}</strong>
              <span class="bot-feature-card-detail">${escapeHtml(feature.detail)}</span>
            </button>
          `).join("")}
        </div>
      </section>

      <section>
        <div class="bot-overview-heading">
          <div>
            <p class="label">Analitik</p>
            <h2>Aktivitas Bot</h2>
            <p class="panel-subtle">Tren ticket dan aktivitas operasional.</p>
          </div>
        </div>
        <div class="bot-chart-grid">
          <article class="bot-dashboard-chart-card">
            <h3>Ticket menurut status</h3>
            <div class="bot-dashboard-canvas-wrap">
              <canvas data-bot-chart="ticket-status" role="img" aria-label="Grafik jumlah ticket menurut status"></canvas>
            </div>
          </article>
          <article class="bot-dashboard-chart-card">
            <h3>Ticket menurut jenis</h3>
            <div class="bot-dashboard-canvas-wrap">
              <canvas data-bot-chart="ticket-type" role="img" aria-label="Grafik jumlah ticket menurut jenis"></canvas>
            </div>
          </article>
          <article class="bot-dashboard-chart-card">
            <h3>Tren ticket per bulan</h3>
            <div class="bot-dashboard-canvas-wrap">
              <canvas data-bot-chart="ticket-month" role="img" aria-label="Grafik tren ticket bulanan"></canvas>
            </div>
          </article>
          ${isAdmin ? `
            <article class="bot-dashboard-chart-card">
              <h3>Pengeluaran token per bulan</h3>
              <div class="bot-dashboard-canvas-wrap">
                <canvas data-bot-chart="token-month" role="img" aria-label="Grafik pengeluaran token bulanan"></canvas>
              </div>
            </article>
          ` : ""}
          ${isAdmin ? `
            <article class="bot-dashboard-chart-card">
              <h3>Top PIC ticket</h3>
              <div class="bot-dashboard-canvas-wrap">
                <canvas data-bot-chart="ticket-pic" role="img" aria-label="Grafik jumlah ticket menurut PIC"></canvas>
              </div>
            </article>
          ` : ""}
        </div>
      </section>
    </div>
  `;

  const historyJob = bot.ticketHistory || { status: "idle", results: [], issues: [], groups: [] };
  const historyDraft = bot.ticketHistoryDraft || { from: "2026-12-20", to: "2026-12-22" };
  const historyConfirming = Boolean(bot.ticketHistoryConfirming);
  const historyStarting = Boolean(bot.ticketHistoryStarting);
  const historyStatusLabels = { idle: "belum dijalankan", running: "berlangsung", completed: "selesai", failed: "gagal" };
  const historyActionLabels = {
    created: "ticket dipulihkan", created_done: "ticket dipulihkan dan selesai",
    completed: "status diperbarui menjadi selesai", unchanged: "tidak diubah",
    needs_review: "perlu pemeriksaan", error: "gagal",
  };
  const historyIssueLabels = {
    invalid_creation: "pesan pembuatan tidak valid",
    invalid_creation_time: "waktu pesan tidak tersedia",
    missing_reply: "balasan bot dengan nomor tidak ditemukan",
    ambiguous_reply: "nomor pada balasan tidak pasti",
    ticket_conflict: "nomor ticket berbenturan",
    multiple_done: "terdapat beberapa laporan selesai",
    unmatched_done: "nomor pada laporan selesai tidak dapat dibaca",
    done_without_source: "pesan pembuatan ticket tidak ditemukan",
    quote_unavailable: "kutipan WhatsApp tidak tersedia",
    existing_media_review: "lampiran ticket perlu diperiksa",
  };
  const historyGroupSelect = (field, label, expectedName) => {
    const matches = whatsappGroups.filter((group) => String(group.name || "").toLowerCase() === expectedName.toLowerCase());
    const selected = historyDraft[field] ?? (matches.length === 1 ? matches[0].id : "");
    return `<label class="field-label"><span>${escapeHtml(label)}</span><select class="input" name="${field}" required>
      <option value="">Pilih grup</option>
      ${whatsappGroups.map((group) => `<option value="${escapeHtml(group.id)}" ${selected === group.id ? "selected" : ""}>${escapeHtml(group.name)} (${escapeHtml(group.id)})</option>`).join("")}
    </select></label>`;
  };
  const historyTab = `
    <section class="panel">
      <div class="panel-head"><div><p class="label">Khusus admin</p><h2>Pemulihan riwayat ticket</h2></div>
        <button class="btn-secondary" type="button" data-bot-history-refresh>${icon("refresh")}Muat grup dan status</button>
      </div>
      <p class="panel-subtle">Backup PocketBase sebelum memulai. Perubahan ticket dari website dan pemrosesan pesan bot dijeda selama pemeriksaan. Jangan mengubah ticket langsung di PocketBase atau menjalankan bot lain selama proses ini. Antrean pesan dan laporan hanya tersimpan di memori dan dapat hilang jika bot restart.</p>
      <p class="panel-subtle">Tanggal membatasi pesan pembuatan; laporan #done diperiksa hingga proses dimulai. Nomor dipulihkan hanya dari balasan bot yang mengutip pesan asli. Pesan tanpa nomor pasti, konflik, dan lampiran yang gagal diunduh dilaporkan. WhatsApp tidak menjamin riwayat yang tersedia lengkap.</p>
      <form class="grid gap-3" data-bot-history-form novalidate>
        <fieldset class="bot-history-fields" ${historyConfirming || historyStarting ? "disabled" : ""}>
          <label class="field-label"><span>Dari (WITA)</span><input class="input" type="date" name="from" required value="${escapeHtml(historyDraft.from)}"></label>
          <label class="field-label"><span>Sampai (WITA)</span><input class="input" type="date" name="to" required value="${escapeHtml(historyDraft.to)}"></label>
          ${historyGroupSelect("source1", "Grup sumber 1", "OPERATIONAL TUS")}
          ${historyGroupSelect("source2", "Grup sumber 2", "TICKETS")}
          ${historyGroupSelect("source3", "Grup sumber 3", "Internal ENG TUS")}
          ${historyGroupSelect("report", "Grup laporan #done", "Grup report engineering")}
        </fieldset>
        <div class="form-actions"><button class="btn-primary" type="submit" ${historyConfirming || historyStarting || historyJob.status === "running" || !whatsappGroups.length ? "disabled" : ""}>${icon("history")}${historyStarting ? "Mengirim permintaan..." : "Mulai pemeriksaan dan pemulihan"}</button></div>
      </form>
      ${bot.ticketHistoryError ? `<p role="alert">${escapeHtml(bot.ticketHistoryError)}</p>` : ""}
      ${historyConfirming ? `
        <div class="grid gap-2 mt-4" role="alert">
          <strong>Pastikan backup PocketBase tersedia sebelum melanjutkan.</strong>
          <p>Pesan bot dan perubahan ticket akan dijeda selama pemeriksaan.</p>
          <div class="form-actions">
            <button class="btn-primary" type="button" data-bot-history-confirm>Ya, mulai pemulihan</button>
            <button class="btn-secondary" type="button" data-bot-history-cancel>Batal</button>
          </div>
        </div>
      ` : ""}
      ${historyStarting ? `<p role="status">Mengirim permintaan ke server. ${bot.ticketHistoryStartingSlow ? "Server belum merespons. Jangan mulai ulang; tunggu atau muat status." : "Mohon tunggu."}</p>` : ""}
      <div class="grid gap-2 mt-4" aria-live="polite">
        <strong>Status: ${historyStarting ? "memulai" : escapeHtml(historyStatusLabels[historyJob.status] || historyJob.status || "belum dijalankan")} ${historyStarting ? "" : escapeHtml(historyJob.phase || "")}</strong>
        ${historyJob.error ? `<p role="alert">${escapeHtml(historyJob.error)}</p>` : ""}
        ${(historyJob.groups || []).map((group) => `<p>${escapeHtml(group.name)}: ${escapeHtml(String(group.count))} pesan; ${group.covered ? "mencapai awal rentang" : "awal rentang belum tercapai"}${group.limit_reached ? " (batas pesan tercapai)" : ""}.</p>`).join("")}
        ${(historyJob.results || []).length ? `<h3>Hasil (${historyJob.results.length})</h3>${historyJob.results.map((item) => `<p>${escapeHtml(item.ticket_id)}: ${escapeHtml(historyActionLabels[item.action] || item.action)} ${escapeHtml(item.detail || "")}</p>`).join("")}` : ""}
        ${(historyJob.issues || []).length ? `<h3>Perlu pemeriksaan (${historyJob.issues.length})</h3>${historyJob.issues.map((item) => `<p>${escapeHtml(item.ticket_id || item.group || "-")}: ${escapeHtml(historyIssueLabels[item.kind] || item.kind)} ${escapeHtml(item.ticket_id && item.group ? `· ${item.group}` : "")} ${escapeHtml(item.created_at ? `· ${item.created_at} WITA` : "")} ${escapeHtml(item.detail || item.content || item.message_id || "")}</p>`).join("")}` : ""}
      </div>
    </section>
  `;

  const ticketsTab = `
    <div class="grid grid-cols-1 gap-4">
      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Filter</p>
            <h2>Cari Ticket</h2>
          </div>
          <div class="bot-ticket-toolbar">
            <span class="panel-subtle" data-bot-ticket-count data-total="${escapeHtml(String(ticketTotal))}">${visibleTickets.length} dari ${ticketTotal} ticket</span>
            ${isAdmin ? `
              <button class="btn-primary" type="button" data-bot-ticket-export>${icon("download")}Generate Laporan Excel</button>
              <label class="bot-ticket-select-all">
                <input type="checkbox" data-bot-ticket-select-visible ${visibleTickets.length > 0 && selectedVisibleTicketCount === visibleTickets.length ? "checked" : ""}>
                <span>Pilih semua tampil</span>
              </label>
              <button class="btn-danger" type="button" data-bot-ticket-delete-selected ${selectedTicketIds.size ? "" : "disabled"}>${icon("delete")}<span data-bot-ticket-delete-label>Hapus terpilih (${selectedTicketIds.size})</span></button>
            ` : ""}
          </div>
        </div>
        <form class="grid grid-cols-1 gap-3 md:grid-cols-[1fr_auto]" data-bot-search-form>
          <label class="field-label">Kata Kunci
            <input class="input" type="search" name="query" value="${escapeHtml(query)}" placeholder="ID, isi, pelapor, grup, no. HP, PIC">
          </label>
          <button class="btn-primary" type="submit">${icon("search")}Cari</button>
        </form>
        <div class="bot-filter-row mt-4">
          <button class="bot-filter-btn ${statusFilter ? "" : "active"}" type="button" data-bot-status-filter="">Semua Status</button>
          ${TICKET_STATUSES.map(
            (item) => `<button class="bot-filter-btn ${statusFilter === item ? "active" : ""}" type="button" data-bot-status-filter="${item}">${escapeHtml(item)}</button>`,
          ).join("")}
        </div>
        <div class="bot-filter-row mt-2">
          <button class="bot-filter-btn ${typeFilter ? "" : "active"}" type="button" data-bot-type-filter="">Semua Tipe</button>
          ${TICKET_TYPES.map(
            (item) => `<button class="bot-filter-btn ${typeFilter === item ? "active" : ""}" type="button" data-bot-type-filter="${item}">${escapeHtml(item)}</button>`,
          ).join("")}
        </div>
      </section>

      <div class="bot-ticket-list" data-bot-ticket-list>
        ${tickets
          .map((ticket) => {
            const ticketId = ticket.ticket_id || "";
            const matches = ticketMatches(ticket, query, statusFilter, typeFilter);
            const searchText = ticketSearchText(ticket);
            const displayReporter = ticketReporterName(ticket);
            const displayChat = ticketChatName(ticket);
            const photoUrls = ticketPhotoUrls(ticket);
            const progressUpdates = Array.isArray(ticket.progress_updates) ? ticket.progress_updates : [];
            const photoUrl = photoUrls[0] || progressUpdates.flatMap((update) => update.photo_urls || [])[0] || "";
            return `
        <div class="bot-ticket-row" data-bot-ticket-row="${escapeHtml(ticketId)}" data-bot-original-status="${escapeHtml(ticket.status || "")}" data-bot-search-text="${escapeHtml(searchText)}" data-bot-search-status="${escapeHtml(ticket.status || "")}" data-bot-search-type="${escapeHtml(ticket.type || "")}" style="${matches ? "" : "display:none"}">
          ${isAdmin ? `
            <label class="bot-ticket-select">
              <input type="checkbox" data-bot-ticket-select="${escapeHtml(ticketId)}" aria-label="Pilih ticket ${escapeHtml(ticketId)}" ${selectedTicketIds.has(ticketId) ? "checked" : ""}>
            </label>
          ` : ""}
          <details class="panel bot-ticket-card" data-bot-ticket="${escapeHtml(ticketId)}">
          <summary class="bot-ticket-summary">
            <div class="bot-ticket-heading">
              <div class="bot-ticket-heading-line">
                <strong class="bot-ticket-id">${escapeHtml(ticketId || "Ticket")}</strong>
                ${chip(escapeHtml(ticket.status || "-"), TICKET_STATUS_VARIANT[ticket.status] || "neutral")}
                <span class="bot-ticket-type">${escapeHtml(ticket.type || "-")} · ${escapeHtml(ticket.priority || "-")}</span>
              </div>
              <p class="bot-ticket-preview">${escapeHtml(ticketPreview(ticket.content))}</p>
              <p class="panel-subtle bot-ticket-origin">${escapeHtml(displayReporter)} · ${escapeHtml(displayChat)}</p>
            </div>
            ${photoUrl ? `
              <span class="bot-ticket-thumbnail-wrap">
                ${isTicketVideoUrl(photoUrl)
                  ? `<video class="bot-ticket-thumbnail" src="${escapeHtml(photoUrl)}#t=0.1" preload="metadata" muted></video>`
                  : `<img class="bot-ticket-thumbnail" src="${escapeHtml(photoUrl)}" alt="Foto ticket ${escapeHtml(ticketId)}" loading="lazy" decoding="async">`}
                ${photoUrls.length > 1 ? `<span class="bot-ticket-photo-count">+${photoUrls.length - 1}</span>` : ""}
              </span>` : ""}
          </summary>
          <div class="bot-ticket-detail-body">
            <div class="bot-ticket-main">
            <section class="bot-ticket-content">
              <h3>Isi Ticket</h3>
              <p>${escapeHtml(ticket.content || "-")}</p>
            </section>
            ${photoUrls.length ? `
            <section class="bot-ticket-photo">
              <h3>Dokumentasi (${photoUrls.length})</h3>
              <div class="bot-ticket-photo-grid">
                ${photoUrls.map((url, index) => `
                  ${isTicketVideoUrl(url)
                    ? `<span class="bot-ticket-photo-item"><video src="${escapeHtml(url)}" controls preload="metadata"></video><span>Video ${index + 1}</span></span>`
                    : `<a class="bot-ticket-photo-item" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">
                    <img src="${escapeHtml(url)}" alt="Dokumentasi ${index + 1} ticket ${escapeHtml(ticketId)}" loading="lazy" decoding="async">
                    <span>Foto ${index + 1}</span>
                  </a>`}
                `).join("")}
              </div>
            </section>` : ""}
            ${progressUpdates.length ? `
            <section class="bot-ticket-progress">
              <h3>Riwayat Progress (${progressUpdates.length})</h3>
              <div class="bot-ticket-progress-list">
                ${progressUpdates.map((update) => {
                  const updatePhotoUrls = Array.isArray(update.photo_urls) ? update.photo_urls : [];
                  const isCompletion = update.kind === "completion";
                  return `
                    <article class="bot-ticket-progress-entry">
                      <p class="bot-ticket-progress-meta"><strong>${isCompletion ? "Penyelesaian ticket" : escapeHtml(update.author || "Teknisi")}</strong> · ${escapeHtml(formatDateTime(update.created_at))}</p>
                      <p class="bot-ticket-progress-note">${escapeHtml(update.note || "-")}</p>
                      ${updatePhotoUrls.length ? `
                        <h4>Dokumentasi ${isCompletion ? "penyelesaian" : "update"} (${updatePhotoUrls.length})</h4>
                        <div class="bot-ticket-photo-grid">
                          ${updatePhotoUrls.map((url, index) => isTicketVideoUrl(url) ? `
                            <span class="bot-ticket-photo-item"><video src="${escapeHtml(url)}" controls preload="metadata"></video><span>Video ${index + 1}</span></span>
                          ` : `
                            <a class="bot-ticket-photo-item" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">
                              <img src="${escapeHtml(url)}" alt="Foto update ${index + 1} ticket ${escapeHtml(ticketId)}" loading="lazy" decoding="async">
                              <span>Foto ${index + 1}</span>
                            </a>
                          `).join("")}
                        </div>
                      ` : ""}
                    </article>
                  `;
                }).join("")}
              </div>
            </section>` : ""}
            </div>
            <div class="bot-ticket-sidebar">
            <section class="bot-ticket-update">
            <h3>Perbarui Ticket</h3>
            <div class="bot-ticket-update-fields">
              <label class="field-label">Status
                <select class="input" data-bot-ticket-status="${escapeHtml(ticketId)}">
                  ${TICKET_STATUSES.map(
                    (item) => `<option value="${item}" ${ticket.status === item ? "selected" : ""}>${escapeHtml(item)}</option>`,
                  ).join("")}
                </select>
              </label>
              <label class="field-label">PIC
                <input class="input" type="text" maxlength="80" data-bot-ticket-pic="${escapeHtml(ticketId)}" value="${escapeHtml(ticket.pic || "")}" placeholder="Nama PIC">
              </label>
            </div>
            <label class="field-label mt-3">Keterangan progress atau penyelesaian (opsional)
              <textarea class="input" rows="3" maxlength="500" data-bot-ticket-note="${escapeHtml(ticketId)}" placeholder="Jelaskan tindakan atau penyelesaian"></textarea>
            </label>
            <label class="field-label mt-3">Tambah foto atau video
              <input class="input" type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/3gpp,video/webm,video/x-matroska,.mov,.3gp,.webm,.mkv" data-bot-ticket-media="${escapeHtml(ticketId)}" aria-describedby="bot-ticket-media-hint-${escapeHtml(ticketId)}">
            </label>
            <p class="panel-subtle bot-ticket-media-hint" id="bot-ticket-media-hint-${escapeHtml(ticketId)}">Maksimal 20 lampiran per ticket; foto 8 MB, total per penyimpanan 64 MB, dan satu video per penyimpanan. Video dikompres oleh layanan bot.</p>
            <div class="form-actions mt-3">
              <button class="btn-primary" type="button" data-bot-ticket-save="${escapeHtml(ticketId)}">${icon("save")}Simpan</button>
            </div>
            <p role="status" data-bot-ticket-save-message></p>
            </section>
            <section class="bot-ticket-details">
            <h3>Rincian Ticket</h3>
            <dl class="bot-meta">
              <dt>Tipe</dt><dd>${escapeHtml(ticket.type || "-")}</dd>
              <dt>Prioritas</dt><dd>${escapeHtml(ticket.priority || "-")}</dd>
              <dt>Pelapor</dt><dd>${escapeHtml(displayReporter)}</dd>
              <dt>No. HP</dt><dd>${escapeHtml(ticket.reporter_phone || "-")}</dd>
              <dt>Asal Chat / Grup</dt><dd>${escapeHtml(displayChat)}</dd>
              <dt>PIC</dt><dd>${escapeHtml(ticket.pic || "-")}</dd>
              <dt>Dibuat</dt><dd>${escapeHtml(formatDateTime(ticket.created_at))}</dd>
              <dt>Diperbarui</dt><dd>${escapeHtml(formatDateTime(ticket.updated_at))}</dd>
              ${ticket.resolution ? `<dt>Resolusi</dt><dd>${escapeHtml(ticket.resolution)}</dd>` : ""}
              ${ticket.updates ? `<dt>Riwayat update</dt><dd>${escapeHtml(ticket.updates).replace(/\r?\n/g, "<br>")}</dd>` : ""}
            </dl>
            </section>
            </div>
          </div>
          </details>
        </div>
            `;
          })
          .join("")}
      </div>
      <div class="empty-state" data-bot-ticket-empty style="${visibleTickets.length ? "display:none" : ""}">${icon("search_off")}Tidak ada ticket yang cocok dengan filter.</div>
      <nav class="pagination-bar" data-bot-ticket-pagination aria-label="Pagination ticket">
        <span data-bot-ticket-pagination-label>Halaman ${ticketPage} dari ${ticketTotalPages} · ${firstTicket}-${lastTicket} dari ${ticketTotal}</span>
        <div class="flex flex-wrap gap-2">
          <button class="btn-secondary small" type="button" data-bot-ticket-page="${ticketPage - 1}" ${ticketPage <= 1 ? "disabled" : ""}>${icon("chevron_left")}Sebelumnya</button>
          <button class="btn-secondary small" type="button" data-bot-ticket-page="${ticketPage + 1}" ${ticketPage >= ticketTotalPages ? "disabled" : ""}>Berikutnya${icon("chevron_right")}</button>
        </div>
      </nav>
    </div>
  `;

  const tokenSettingsSections = `
      <section class="panel">
        <div class="panel-head"><div>
          <p class="label">Cadangan pesan token</p>
          <h2>Grup Pendataan dan Save</h2>
          <p class="panel-subtle">Semua pesan dan media dari kontak admin token di grup sumber diteruskan ke grup Save, termasuk pesan dengan format yang salah. Kedua grup harus diizinkan di Grup Bot.</p>
        </div></div>
        <form class="grid gap-3" data-bot-token-groups-form>
          <label class="field-label">Grup sumber pendataan
            <select class="input" name="source"><option value="">Tidak dipilih</option>
              ${settings.tokenSourceGroupId && !checklistGroups.some((group) => group.id === settings.tokenSourceGroupId) ? `<option value="${escapeHtml(settings.tokenSourceGroupId)}" selected>${escapeHtml(settings.tokenSourceGroupId)} (tidak tersedia)</option>` : ""}
              ${checklistGroups.map((group) => `<option value="${escapeHtml(group.id)}" ${settings.tokenSourceGroupId === group.id ? "selected" : ""}>${escapeHtml(group.name)}</option>`).join("")}
            </select>
          </label>
          <label class="field-label">Grup tujuan Save
            <select class="input" name="target"><option value="">Tidak dipilih</option>
              ${settings.tokenSaveGroupId && !checklistGroups.some((group) => group.id === settings.tokenSaveGroupId) ? `<option value="${escapeHtml(settings.tokenSaveGroupId)}" selected>${escapeHtml(settings.tokenSaveGroupId)} (tidak tersedia)</option>` : ""}
              ${checklistGroups.map((group) => `<option value="${escapeHtml(group.id)}" ${settings.tokenSaveGroupId === group.id ? "selected" : ""}>${escapeHtml(group.name)}</option>`).join("")}
            </select>
          </label>
          <p class="panel-subtle">Kosongkan keduanya untuk menonaktifkan penerusan. Tanpa grup sumber, pendataan tetap mengikuti grup bot yang diizinkan.</p>
          <button class="btn-primary" type="submit">${icon("save")}Simpan Grup Token</button>
        </form>
      </section>
      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Akses pembelian token</p>
            <h2>Kontak Admin Engineering</h2>
            <p class="panel-subtle">Pilih kontak seperti Admin Engineers, lalu simpan. Hanya nomor kontak terpilih di grup yang diizinkan dapat mencatat token; nama profil saja tidak memberikan akses. Pengirim lain tidak akan direspons.</p>
          </div>
          <button class="btn-secondary" type="button" data-bot-token-senders-load ${bot.contactsLoading ? "disabled" : ""}>${icon("contacts")}${bot.contactsLoading ? "Memuat..." : "Muat kontak"}</button>
        </div>
        ${bot.contactsError ? `<p class="text-xs text-red-600">${escapeHtml(bot.contactsError)}</p>` : ""}
        <form class="grid gap-3" data-bot-token-senders-form>
          <div class="grid max-h-60 gap-2 overflow-y-auto">
            ${tokenMissingContacts.map((id) => `
              <label class="flex items-center gap-2">
                <input type="checkbox" name="token_sender_ids" value="${escapeHtml(id)}" checked>
                <span>${escapeHtml(id)} (kontak belum dimuat atau tidak tersedia)</span>
              </label>
            `).join("")}
            ${tokenContacts.map((contact) => `
              <label class="flex items-center gap-2">
                <input type="checkbox" name="token_sender_ids" value="${escapeHtml(contact.id)}" ${tokenSenderIds.has(contact.id) ? "checked" : ""}>
                <span>${escapeHtml(contact.name || contact.number)} · ${escapeHtml(contact.number)}</span>
              </label>
            `).join("")}
          </div>
          ${bot.contactsLoaded && !tokenContacts.length ? `<p class="panel-subtle">Tidak ada kontak WhatsApp tersedia.</p>` : ""}
          <button class="btn-primary" type="submit" ${bot.contactsLoaded && !bot.tokenSenderSaving ? "" : "disabled"}>${icon("save")}Simpan Kontak Admin</button>
        </form>
      </section>
  `;

  const tokenSummarySection = `
      <section class="panel bot-token-summary">
        <div class="panel-head">
          <div>
            <p class="label">Pembelian listrik prabayar</p>
            <h2>Ringkasan Pengeluaran Token</h2>
            <p class="panel-subtle">Total mencakup semua transaksi yang tercatat.</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button class="btn-primary" type="button" data-bot-token-purchase-export>${icon("download")}Unduh Excel</button>
            <button class="btn-secondary" type="button" data-bot-token-purchase-pdf>${icon("picture_as_pdf")}Unduh PDF</button>
          </div>
        </div>
        <div class="bot-token-overview">
          <div class="bot-token-stats">
          ${renderStatTile("Transaksi", Number(tokenPurchaseSummary.count) || 0, "receipt_long", ui)}
          ${renderStatTile("Total pengeluaran", formatRupiah(tokenPurchaseSummary.totalAmount), "payments", ui)}
          ${renderStatTile("Transaksi bulan ini", Number(tokenPurchaseSummary.monthCount) || 0, "today", ui)}
          ${renderStatTile("Pengeluaran bulan ini", formatRupiah(tokenPurchaseSummary.monthAmount), "account_balance_wallet", ui)}
          </div>
          <article class="metric-card token-balance-card">
            <div class="bot-token-balance-info">
              <div class="bot-token-stat-label">${icon("account_balance_wallet")}<span>Sisa saldo</span></div>
              <strong>${hasTokenBalance ? escapeHtml(formatRupiah(tokenBalance.balance)) : "Belum diinput"}</strong>
              <p>Pengeluaran token mengurangi saldo otomatis.</p>
              <p class="panel-subtle">Terakhir ditambah: ${escapeHtml(formatDateTime(tokenBalance.updated_at))}</p>
              ${tokenBalanceIsLow ? `
                <p class="rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
                  Saldo di bawah ${escapeHtml(formatRupiah(tokenBalanceLowThreshold))}.
                </p>
              ` : ""}
            </div>
            <div class="bot-token-balance-forms">
            ${hasTokenBalance ? `
              <form class="grid gap-2" data-bot-token-balance-topup-form>
                <label class="field-label">Top up (Rp)
                  <input class="input" type="number" name="amount" min="1" step="1" required placeholder="Contoh: 5000000">
                </label>
                <button class="btn-primary w-full justify-center" type="submit" ${bot.balanceSaving ? "disabled" : ""}>${icon("add")}Tambah</button>
              </form>
            ` : `
              <form class="grid gap-2" data-bot-token-balance-form>
                <label class="field-label">Saldo awal (Rp)
                  <input class="input" type="number" name="balance" min="0" step="1" required value="${escapeHtml(String(tokenBalanceDraft))}" placeholder="Contoh: 10000000">
                </label>
                <button class="btn-primary w-full justify-center" type="submit" ${bot.balanceSaving ? "disabled" : ""}>${icon("save")}Simpan awal</button>
              </form>
            `}
            <form class="grid gap-2" data-bot-token-admin-fee-form>
              <label class="field-label">Biaya admin per transaksi (Rp)
                <input class="input" type="number" name="admin_fee" min="0" step="1" required value="${escapeHtml(String(Number(tokenBalance.admin_fee) || 0))}">
              </label>
              <button class="btn-secondary w-full justify-center" type="submit" ${bot.balanceSaving ? "disabled" : ""}>${icon("save")}Simpan biaya admin</button>
              <p class="panel-subtle">Otomatis dikurangkan dari saldo di setiap transaksi baru.</p>
            </form>
            </div>
          </article>
        </div>
      </section>
  `;

  const tokenAlertSection = `
      <section class="panel" data-bot-token-alert-panel>
        <div class="panel-head">
          <div>
            <p class="label">Notifikasi saldo</p>
            <h2>Kirim Rekap Saat Saldo Menipis</h2>
            <p class="panel-subtle">Saat sisa saldo mencapai batas, bot mengirim pesan dan rekap Excel ke kontak WhatsApp pilihan.</p>
          </div>
        </div>
        ${tokenAlert ? `
          <form class="grid gap-3" data-bot-token-alert-form>
            <label class="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" name="enabled" ${tokenAlert.enabled ? "checked" : ""}>
              Aktifkan notifikasi
            </label>
            <label class="field-label">Batas saldo (Rp)
              <input class="input" type="number" name="threshold" min="0" step="1" required value="${escapeHtml(String(tokenAlert.threshold))}">
            </label>
            <div>
              <p class="field-label">Penerima (${tokenAlert.recipients.length})</p>
              <div class="flex flex-wrap gap-2">
                ${tokenAlert.recipients.length ? tokenAlert.recipients.map((recipient) => `
                  <span class="chip">
                    ${escapeHtml(recipient.name || recipient.id.replace("@c.us", ""))}
                    <button type="button" class="ml-1" title="Hapus" data-bot-token-alert-remove="${escapeHtml(recipient.id)}">${icon("close")}</button>
                  </span>
                `).join("") : `<span class="panel-subtle">Belum ada penerima.</span>`}
              </div>
            </div>
            <div class="grid gap-2">
              <div class="flex flex-col gap-2 sm:flex-row">
                <input class="input" type="search" data-bot-token-alert-contact-search value="${escapeHtml(contactQuery)}" placeholder="Cari kontak WhatsApp (nama atau nomor)">
                <button class="btn-secondary" type="button" data-bot-token-alert-load-contacts ${bot.contactsLoading ? "disabled" : ""}>${icon("contacts")}${bot.contactsLoading ? "Memuat..." : "Muat kontak"}</button>
              </div>
              ${bot.contactsError ? `<p class="text-xs text-red-600">${escapeHtml(bot.contactsError)}</p>` : ""}
              ${visibleContacts.length ? `
                <div class="grid max-h-60 gap-1 overflow-y-auto rounded-lg border p-2">
                  ${visibleContacts.map((contact) => `
                    <button type="button" class="flex items-center justify-between rounded px-2 py-1 text-left text-sm hover:bg-slate-100" data-bot-token-alert-add="${escapeHtml(contact.id)}" data-name="${escapeHtml(contact.name)}">
                      <span>${escapeHtml(contact.name || contact.number)}</span>
                      <span class="text-xs text-slate-500">${escapeHtml(contact.number)}</span>
                    </button>
                  `).join("")}
                </div>
              ` : (bot.contactsLoaded ? `<p class="panel-subtle">Tidak ada kontak yang cocok.</p>` : "")}
            </div>
            <button class="btn-primary justify-center" type="submit" ${bot.tokenAlertSaving ? "disabled" : ""}>${icon("save")}Simpan notifikasi</button>
            ${tokenAlert.notified_at ? `<p class="panel-subtle">Terakhir terkirim: ${escapeHtml(formatDateTime(tokenAlert.notified_at))}. Dikirim ulang setelah saldo naik di atas batas lalu turun lagi.</p>` : ""}
          </form>
        ` : `<p class="panel-subtle">Memuat pengaturan...</p>`}
      </section>
  `;

  const tokenPurchasesTab = `
    <div class="grid grid-cols-1 gap-4">
      ${tokenSummarySection}
      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Riwayat transaksi</p>
            <h2>Pembelian Token</h2>
            <p class="panel-subtle">Menampilkan ${firstTokenPurchase}-${lastTokenPurchase} dari ${tokenPurchaseTotal} transaksi.</p>
          </div>
          <button class="btn-primary" type="button" data-bot-token-purchase-new ${bot.tokenPurchaseSaving || tokenPurchaseDraft ? "disabled" : ""}>${icon("add")}Tambah Manual</button>
        </div>
        ${bot.tokenPurchaseNotice ? `<p role="status" class="rounded-lg border border-green-300 bg-green-50 p-3 text-sm text-green-800">${escapeHtml(bot.tokenPurchaseNotice)}</p>` : ""}
        ${tokenPurchaseDraft ? `
          <form class="grid gap-3 rounded-lg border p-4" data-bot-token-purchase-form>
            <h3>${tokenPurchaseDraft.id ? "Edit Transaksi Token" : "Tambah Transaksi Token"}</h3>
            ${bot.tokenPurchaseError ? `<p role="alert" class="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">${escapeHtml(bot.tokenPurchaseError)}</p>` : ""}
            <p class="panel-subtle">Nominal dan biaya admin memengaruhi saldo. Koreksi transaksi lama menyesuaikan saldo sebesar selisihnya.</p>
            ${!hasTokenBalance ? `<p class="panel-subtle">Saldo awal belum diatur. Masukkan saldo saat ini; transaksi sebelumnya tidak akan dikurangi lagi.</p>` : ""}
            <div class="grid gap-3 sm:grid-cols-2">
              <label class="field-label">Nama ruangan
                <input class="input" name="room_name" maxlength="100" required value="${escapeHtml(tokenPurchaseDraft.room_name || "")}">
              </label>
              <label class="field-label">Waktu transaksi (WITA)
                <input class="input" type="datetime-local" name="date" required value="${escapeHtml(tokenPurchaseDraft.date || "")}">
              </label>
              <label class="field-label">Nominal (Rp)
                <input class="input" type="number" name="amount" min="1" step="1" required value="${escapeHtml(String(tokenPurchaseDraft.amount ?? ""))}">
              </label>
              <label class="field-label">Biaya admin (Rp)
                <input class="input" type="number" name="admin_fee" min="0" step="1" required value="${escapeHtml(String(tokenPurchaseDraft.admin_fee ?? 0))}">
              </label>
            </div>
            <label class="field-label">Keperluan
              <textarea class="input" name="purpose" maxlength="500" required>${escapeHtml(tokenPurchaseDraft.purpose || "")}</textarea>
            </label>
            <label class="field-label">Foto bukti (opsional, maksimal 8 MB)
              <input class="input" type="file" name="photo" accept="image/jpeg,image/png,image/webp,image/gif">
            </label>
            <p class="panel-subtle">${tokenPurchaseDraft.photo ? `Foto dipilih: ${escapeHtml(tokenPurchaseDraft.photo.name)}` : tokenPurchaseDraft.hasPhoto ? "Foto lama tetap disimpan jika tidak memilih foto baru." : "Belum ada foto dipilih."}</p>
            <div class="flex flex-wrap gap-2">
              <button class="btn-primary" type="submit" ${bot.tokenPurchaseSaving ? "disabled" : ""}>${icon("save")}${bot.tokenPurchaseSaving ? "Menyimpan..." : "Simpan Transaksi"}</button>
              <button class="btn-secondary" type="button" data-bot-token-purchase-cancel ${bot.tokenPurchaseSaving ? "disabled" : ""}>Batal</button>
            </div>
          </form>
        ` : ""}
        <form class="flex flex-col gap-2 sm:flex-row" data-bot-token-purchase-search-form>
          <input class="input" type="search" name="query" value="${escapeHtml(tokenPurchaseQuery)}" placeholder="Cari ruangan, keperluan, pengirim, atau grup">
          <button class="btn-secondary" type="submit">${icon("search")}Cari</button>
        </form>
        ${tokenPurchases.length ? `<div class="table-wrap mt-3">
          <table class="data-table">
            <thead><tr><th>Waktu</th><th>Ruangan</th><th>Nominal</th><th>Keperluan</th><th>Foto bukti</th><th>Pengirim</th><th>Grup</th><th>Aksi</th></tr></thead>
            <tbody>${tokenPurchases.map((purchase) => `
              <tr>
                <td>${escapeHtml(formatDateTime(purchase.created_at))}</td>
                <td><strong>${escapeHtml(purchase.room_name || "-")}</strong></td>
                <td>${escapeHtml(formatRupiah(purchase.amount))}</td>
                <td>${escapeHtml(purchase.purpose || "-")}</td>
                <td>${purchase.photo_url ? `<a href="${escapeHtml(purchase.photo_url)}" target="_blank" rel="noopener noreferrer" aria-label="Buka foto bukti ${escapeHtml(purchase.room_name || "pembelian token")}"><img class="h-14 max-w-20 rounded border object-cover" src="${escapeHtml(purchase.photo_url)}" alt="Foto bukti ${escapeHtml(purchase.room_name || "pembelian token")}" loading="lazy" decoding="async"></a>` : `<span class="text-slate-500">-</span>`}</td>
                <td>${escapeHtml(purchase.sender || "-")}${purchase.sender_phone ? `<br><span class="text-xs text-slate-500">${escapeHtml(purchase.sender_phone)}</span>` : ""}</td>
                <td>${escapeHtml(purchase.group_name || (purchase.sender === "Input manual (admin)" ? "Input manual" : "Chat pribadi"))}</td>
                <td><button class="btn-secondary small" type="button" data-bot-token-purchase-edit="${escapeHtml(purchase.id || "")}" ${bot.tokenPurchaseSaving || tokenPurchaseDraft ? "disabled" : ""}>${icon("edit")}Edit</button></td>
              </tr>`).join("")}</tbody>
          </table>
        </div>` : `<div class="empty-state">${icon("receipt_long")}Belum ada transaksi pembelian token.</div>`}
        <nav class="pagination-bar" data-bot-token-purchase-pagination aria-label="Pagination pembelian token">
          <span>Halaman ${tokenPurchasePage} dari ${tokenPurchaseTotalPages}</span>
          <div class="flex flex-wrap gap-2">
            <button class="btn-secondary small" type="button" data-bot-token-purchase-page="${tokenPurchasePage - 1}" ${tokenPurchasePage <= 1 ? "disabled" : ""}>${icon("chevron_left")}Sebelumnya</button>
            <button class="btn-secondary small" type="button" data-bot-token-purchase-page="${tokenPurchasePage + 1}" ${tokenPurchasePage >= tokenPurchaseTotalPages ? "disabled" : ""}>Berikutnya${icon("chevron_right")}</button>
          </div>
        </nav>
      </section>
      ${tokenSettingsSections}
      ${tokenAlertSection}
    </div>
  `;

  const settingsTab = `
    <div class="grid grid-cols-1 gap-4">
      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Session WhatsApp</p>
            <h2>Status dan Koneksi</h2>
            <div data-bot-connection-info>${renderBotConnectionInfo(status, ui)}</div>
          </div>
          <span data-bot-status-badge>${renderBotStatusBadge(status, ui)}</span>
        </div>
        <div data-bot-connection-error>${renderBotConnectionError(status, ui)}</div>
        <div data-bot-connection-details>${renderBotConnectionDetails(status, ui)}</div>
        <div class="form-actions mt-4">
          <button class="btn-primary" type="button" data-bot-action="start" ${isBusy || isReady || isConnecting || isUnavailable ? "disabled" : ""}>${icon("qr_code_2")}Hubungkan / QR</button>
          <button class="btn-secondary" type="button" data-bot-action="stop" ${isBusy || isDown ? "disabled" : ""}>${icon("stop")}Putuskan</button>
          <button class="btn-secondary" type="button" data-bot-action="restart" ${isBusy || isUnavailable ? "disabled" : ""}>${icon("restart_alt")}Hubungkan ulang</button>
          <button class="btn-secondary" type="button" data-bot-action="logout" ${isBusy ? "disabled" : ""}>${icon("logout")}Logout perangkat</button>
          ${isAdmin ? `<button class="btn-danger" type="button" data-bot-action="reset" ${isBusy ? "disabled" : ""}>${icon("delete_forever")}Hapus sesi lama & QR baru</button>` : ""}
          <button class="btn-secondary" type="button" data-bot-action="reload">${icon("refresh")}Reload</button>
        </div>
        <div class="mt-4" data-bot-connection-progress>${connectionProgress}</div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Konfigurasi</p>
            <h2>Pengaturan Bot</h2>
            <p class="panel-subtle">Atur perilaku bot WhatsApp Engineering.</p>
          </div>
        </div>
        <form class="grid grid-cols-1 gap-4" data-bot-settings-form>
          <div class="bot-setting-toggles">
          <label class="check-row">
            <input type="checkbox" data-bot-setting="enabled" ${settings.enabled ? "checked" : ""}>
            <span>Aktifkan bot</span>
          </label>
          <label class="check-row">
            <input type="checkbox" data-bot-setting="groupOnly" ${settings.groupOnly ? "checked" : ""}>
            <span>Hanya proses pesan dari grup</span>
          </label>
          <label class="check-row">
            <input type="checkbox" data-bot-setting="mentionSender" ${settings.mentionSender ? "checked" : ""}>
            <span>Sebut pengirim saat membuat ticket</span>
          </label>
          <label class="check-row">
            <input type="checkbox" data-bot-setting="autoReplyEnabled" ${settings.autoReplyEnabled ? "checked" : ""}>
            <span>Aktifkan auto reply</span>
          </label>
          <label class="check-row">
            <input type="checkbox" data-bot-setting="dailySummaryEnabled" ${settings.dailySummaryEnabled ? "checked" : ""}>
            <span>Aktifkan ringkasan harian</span>
          </label>
          </div>
          <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label class="field-label">Prefix
              <input class="input" type="text" data-bot-setting="prefix" value="${escapeHtml(settings.prefix || "")}" placeholder="mis. /ticket">
            </label>
            <label class="field-label">Report Group ID
              <input class="input" type="text" data-bot-setting="reportGroupId" value="${escapeHtml(settings.reportGroupId || "")}" placeholder="628xxx@g.us">
            </label>
            <label class="field-label">Jam Ringkasan Harian
              <input class="input" type="number" min="0" max="23" data-bot-setting="dailySummaryHour" value="${escapeHtml(String(settings.dailySummaryHour ?? 0))}">
            </label>
            <label class="field-label">Menit Ringkasan Harian
              <input class="input" type="number" min="0" max="59" data-bot-setting="dailySummaryMinute" value="${escapeHtml(String(settings.dailySummaryMinute ?? 0))}">
            </label>
            <label class="field-label">Retensi Dedupe (hari)
              <input class="input" type="number" min="0" data-bot-setting="dedupeRetentionDays" value="${escapeHtml(String(settings.dedupeRetentionDays ?? 0))}">
            </label>
          </div>
          <label class="field-label">Teks Auto Reply
            <textarea class="input" rows="4" data-bot-setting="autoReplyText" placeholder="Balasan otomatis untuk pengirim">${escapeHtml(settings.autoReplyText || "")}</textarea>
          </label>
          <div class="form-actions">
            <button class="btn-primary" type="submit">${icon("save")}Simpan Pengaturan</button>
          </div>
        </form>
      </section>

      ${isAdmin ? `
        <section class="panel">
          <div class="panel-head">
            <div>
              <p class="label">Perangkat LAN</p>
              <h2>Google Nest</h2>
              <p class="panel-subtle">Pindai perangkat Google Cast di jaringan yang sama, lalu pilih speaker untuk pengumuman ticket.</p>
            </div>
            <button class="btn-secondary" type="button" data-bot-google-nest-scan ${bot.googleNestScanBusy || bot.busy ? "disabled" : ""}>
              ${icon("search")} ${bot.googleNestScanBusy ? "Memindai..." : "Pindai Perangkat"}
            </button>
          </div>
          <p class="panel-subtle mb-3">
            Speaker aktif: ${googleNestIp ? `<strong>${escapeHtml(googleNestIp)}</strong>` : "belum dipilih"}
            ${googleNestScannedAt ? ` · Pemindaian terakhir ${escapeHtml(formatDateTime(googleNestScannedAt))}` : ""}
          </p>
          ${googleNestScanError ? `<p class="text-sm text-red-600" role="alert">${escapeHtml(googleNestScanError)}</p>` : ""}
          ${googleNestDevices.length ? `
            <div class="grid grid-cols-1 gap-2">
              ${googleNestDevices.map((device) => {
                const isSelected = device.address === googleNestIp;
                return `
                  <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 px-4 py-3">
                    <div>
                      <strong>${escapeHtml(device.name)}</strong>
                      <p class="panel-subtle">${escapeHtml(device.address)}</p>
                    </div>
                    ${isSelected
                      ? chip("Aktif", "ok")
                      : `<button class="btn-secondary small" type="button" data-bot-google-nest-use="${escapeHtml(device.address)}" ${bot.busy ? "disabled" : ""}>${icon("volume_up")}Gunakan</button>`}
                  </div>
                `;
              }).join("")}
            </div>
          ` : googleNestScannedAt && !googleNestScanError
            ? `<p class="panel-subtle">Tidak ada perangkat Google Cast yang ditemukan. Pastikan Nest dan server berada di LAN yang sama serta multicast mDNS tidak diblokir.</p>`
            : `<p class="panel-subtle">Pilih Google Nest dari hasil pemindaian. Perubahan tersimpan dan berlaku langsung.</p>`}
          <form class="mt-4 flex flex-wrap items-end gap-3" data-bot-google-nest-manual-form>
            <label class="field-label min-w-[220px] flex-1">Atau masukkan IP speaker
              <input class="input" type="text" inputmode="decimal" autocomplete="off" name="googleNestIp" data-bot-google-nest-manual-ip value="${escapeHtml(googleNestIp)}" placeholder="Contoh: 192.168.1.55" required>
            </label>
            <button class="btn-secondary small" type="submit" ${bot.busy ? "disabled" : ""}>${icon("save")}Gunakan IP</button>
          </form>
          <p class="panel-subtle mt-2">Gunakan IP lokal dari Google Home atau router jika multicast mDNS tidak menemukan speaker.</p>
          ${googleNestIp ? `
            <div class="form-actions mt-3">
              <button class="btn-secondary small" type="button" data-bot-google-nest-clear ${bot.busy ? "disabled" : ""}>${icon("volume_off")}Nonaktifkan pengumuman</button>
            </div>
          ` : ""}
        </section>
      ` : ""}

      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Manual</p>
            <h2>Kirim Pesan Manual</h2>
            <p class="panel-subtle">Kirim pesan bot ke chat atau grup tertentu.</p>
          </div>
        </div>
        <form class="grid grid-cols-1 gap-4" data-bot-send-form>
          <label class="field-label">Chat ID
            <input class="input" type="text" name="chatId" value="${escapeHtml(sendForm.chatId || "")}" placeholder="628xxx@c.us atau 628xxx@g.us">
          </label>
          <label class="field-label">Pesan
            <textarea class="input" rows="3" name="text" placeholder="Isi pesan">${escapeHtml(sendForm.text || "")}</textarea>
          </label>
          <div class="form-actions">
            <button class="btn-primary" type="submit">${icon("send")}Kirim</button>
          </div>
        </form>
      </section>
    </div>
  `;

  const logsTab = `
    <section class="panel">
      <div class="panel-head">
        <div>
          <p class="label">Aktivitas</p>
          <h2>Log Bot</h2>
          <p class="panel-subtle">Maksimal 200 baris terbaru.</p>
        </div>
      </div>
      <div data-bot-logs-content>${
        visibleLogs.length
          ? `<div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Waktu</th>
                    <th>Pengirim</th>
                    <th>Command</th>
                    <th>Detail</th>
                    <th>Ticket</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  ${visibleLogs
                    .map(
                      (log) => `
                    <tr>
                      <td>${escapeHtml(formatDateTime(log.timestamp))}</td>
                      <td>${escapeHtml(log.sender || "-")}</td>
                      <td>${escapeHtml(log.command || "-")}</td>
                      <td>${escapeHtml(log.detail || "-")}</td>
                      <td>${escapeHtml(log.ticket_id || "-")}</td>
                      <td>${escapeHtml(log.status || "-")}</td>
                    </tr>`,
                    )
                    .join("")}
                </tbody>
              </table>
            </div>`
          : `<div class="empty-state">${icon("receipt_long")}Belum ada log bot.</div>`
      }</div>
    </section>
  `;

  const groupSearchText = (group, unavailable = false) =>
    `${group.name || "Grup tanpa nama"} ${group.id}${unavailable ? " tidak tersedia atau tidak diizinkan" : ""}`;
  const unavailableGroup = (id) => ({ id, name: "Grup tidak tersedia" });
  const hasGroupMatch = (groups, missingIds) =>
    groups.some((group) => matchesBotGroupSearch(groupSearchText(group), groupQuery)) ||
    missingIds.some((id) => matchesBotGroupSearch(groupSearchText(unavailableGroup(id), true), groupQuery));
  const groupRow = (group, name, checked, unavailable = false) => {
    const text = groupSearchText(group, unavailable);
    return `<label class="bot-group-row${unavailable ? " is-unavailable" : ""}" data-bot-group-row ${matchesBotGroupSearch(text, groupQuery) ? "" : "hidden"}>
      <input type="checkbox" name="${name}" value="${escapeHtml(group.id)}" ${checked ? "checked" : ""}>
      <span class="bot-group-info" data-bot-group-search-text="${escapeHtml(text)}"><strong>${escapeHtml(group.name || "Grup tanpa nama")}</strong><span>${escapeHtml(group.id)}${unavailable ? " · tidak tersedia atau tidak diizinkan" : ""}</span></span>
    </label>`;
  };
  const groupsTab = `
    <div class="grid gap-4">
    <label class="field-label bot-group-search">Cari grup
      <input class="input" type="search" data-bot-group-search value="${escapeHtml(groupQuery)}" placeholder="Cari nama atau ID grup" autocomplete="off">
    </label>
    <section class="panel">
      <div class="panel-head">
        <div>
          <p class="label">Akses bot</p>
          <h2>Grup WhatsApp yang Diizinkan</h2>
          <p class="panel-subtle">Bot hanya membaca dan membalas pesan dari grup yang dipilih. Pengiriman manual dan pengingat jadwal juga dibatasi ke grup ini.</p>
        </div>
        <button class="btn-secondary" type="button" data-bot-groups-refresh>${icon("refresh")}Muat Ulang Grup</button>
      </div>
      <form class="grid gap-3" data-bot-groups-form>
        ${whatsappGroups.length || missingAllowedIds.length ? `
          <div class="bot-group-list" data-bot-group-list>
            ${whatsappGroups.map((group) => groupRow(group, "allowed_group_ids", allowedGroupDraft.has(group.id))).join("")}
            ${missingAllowedIds.map((id) => groupRow(unavailableGroup(id), "allowed_group_ids", true, true)).join("")}
            <p class="panel-subtle bot-group-empty" data-bot-group-empty ${hasGroupMatch(whatsappGroups, missingAllowedIds) ? "hidden" : ""}>Tidak ada grup yang cocok.</p>
          </div>
        ` : `<div class="empty-state">${icon("groups")}Belum ada grup dimuat. Pastikan WhatsApp terhubung, lalu muat ulang daftar grup.</div>`}
        <div class="form-actions">
          <button class="btn-primary" type="submit" ${whatsappGroups.length && !isBusy ? "" : "disabled"}>${icon("save")}Simpan Pilihan Grup</button>
        </div>
      </form>
    </section>
    <section class="panel">
      <div class="panel-head">
        <div>
          <p class="label">Checklist Harian</p>
          <h2>Grup Pengingat Checklist</h2>
          <p class="panel-subtle">Pilih satu atau beberapa grup yang diizinkan. Kosongkan pilihan dan simpan untuk menghentikan pengiriman pengingat checklist.</p>
          ${!Array.isArray(settings.checklistReminderGroupIds) && !Array.isArray(bot.checklistGroupDraft)
            ? `<p class="panel-subtle">Belum diatur: bot masih memakai grup ringkasan atau grup terakhir yang diizinkan.</p>` : ""}
        </div>
      </div>
      <form class="grid gap-3" data-bot-checklist-groups-form>
        <div class="bot-group-list" data-bot-group-list>
          ${checklistGroups.map((group) => groupRow(group, "checklist_group_ids", checklistGroupIds.has(group.id))).join("")}
          ${missingChecklistIds.map((id) => groupRow(unavailableGroup(id), "checklist_group_ids", true, true)).join("")}
          <p class="panel-subtle bot-group-empty" data-bot-group-empty ${hasGroupMatch(checklistGroups, missingChecklistIds) || !checklistGroups.length && !missingChecklistIds.length ? "hidden" : ""}>Tidak ada grup yang cocok.</p>
        </div>
        ${!checklistGroups.length ? `<p class="panel-subtle">Belum ada grup diizinkan yang dimuat.</p>` : ""}
        <div class="form-actions"><button class="btn-primary" type="submit" ${isBusy ? "disabled" : ""}>${icon("save")}Simpan Grup Pengingat</button></div>
      </form>
    </section>
    </div>
  `;

  const schedulesTab = `
    <div class="grid grid-cols-1 gap-4">
      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Maintenance</p>
            <h2>Buat Jadwal Berulang</h2>
            <p class="panel-subtle">Pengingat dikirim 1 jam sebelum jadwal; ticket maintenance otomatis dibuat pada waktu pelaksanaan.</p>
          </div>
          <div class="form-actions">
            <button class="btn-secondary" type="button" data-bot-schedule-refresh-groups>${icon("refresh")}Muat Ulang Grup</button>
            <button class="btn-secondary" type="button" data-bot-schedule-export>${icon("download")}Generate Laporan</button>
          </div>
        </div>
        <form class="grid grid-cols-1 gap-2" data-bot-schedule-form>
          <div class="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-4">
            <label class="field-label">Nama jadwal
              <input class="input" type="text" name="name" maxlength="100" required placeholder="Contoh: Pemeriksaan AC lantai 2">
            </label>
            <label class="field-label">Frekuensi
              <select class="input" name="frequency" required>
                ${SCHEDULE_FREQUENCIES.map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}
              </select>
            </label>
            <label class="field-label">Tanggal dan waktu mulai (WITA)
              <input class="input" type="datetime-local" name="start_at" min="${scheduleMinimumStart}" value="${defaultScheduleStart}" required>
            </label>
            <label class="field-label">Kirim pengingat ke grup
              <select class="input" name="group_id" required>
                <option value="">${scheduleGroups.length ? "Pilih grup WhatsApp" : "Tidak ada grup dimuat"}</option>
                ${scheduleGroups.map((group) => `<option value="${escapeHtml(group.id)}">${escapeHtml(group.name)}</option>`).join("")}
              </select>
            </label>
          </div>
          <label class="field-label">Deskripsi / pekerjaan
            <textarea class="input" name="description" rows="2" maxlength="1000" required placeholder="Rincian pekerjaan yang perlu dilakukan teknisi"></textarea>
          </label>
          <div class="grid grid-cols-1 gap-2 md:grid-cols-2" data-bot-schedule-weekdays-wrap>
            <fieldset class="field-label" data-bot-schedule-weekdays>
              <legend>Hari pelaksanaan</legend>
              <div class="flex flex-wrap gap-3">
                ${SCHEDULE_WEEKDAYS.map(([value, label]) => `
                  <label class="inline-flex items-center gap-2">
                    <input type="checkbox" name="weekdays" value="${value}" checked>
                    <span>${label}</span>
                  </label>
                `).join("")}
              </div>
            </fieldset>
            <div class="field-label" data-bot-schedule-month-day>
              <input type="hidden" name="day_of_month" value="${Number(defaultScheduleStart.slice(8, 10))}">
              <span>Jadwal berikutnya (otomatis dari tanggal mulai)</span>
              <p class="panel-subtle" data-bot-schedule-preview></p>
              <span class="text-xs text-slate-500">Jika tanggalnya tidak ada di suatu bulan, jadwal berjalan pada hari terakhir bulan itu.</span>
            </div>
          </div>
          <p class="panel-subtle">Harian dan mingguan mengikuti hari yang dipilih. Bulanan hingga tahunan mengikuti tanggal dalam bulan. Zona waktu: Asia/Makassar.</p>
          <div class="form-actions">
            <button class="btn-primary" type="submit" ${scheduleGroups.length ? "" : "disabled"}>${icon("event_available")}Simpan Jadwal</button>
          </div>
        </form>
      </section>

      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Jadwal tersimpan</p>
            <h2>Jadwal Maintenance</h2>
          </div>
        </div>
        ${schedules.length ? `<div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Jadwal</th><th>Frekuensi</th><th>Grup</th><th>Berikutnya</th><th>Status</th><th>Aksi</th></tr></thead>
            <tbody>${schedules.map((schedule) => `
              <tr>
                <td>
                  <strong>${escapeHtml(schedule.name || "-")}</strong><br>
                  <span class="text-xs text-slate-500">${escapeHtml(schedule.description || "")}</span>
                  <div class="mt-2">
                    <button class="btn-danger" type="button" data-bot-schedule-delete="${escapeHtml(schedule.id)}">Hapus Jadwal</button>
                  </div>
                </td>
                <td>${escapeHtml(SCHEDULE_FREQUENCIES.find(([value]) => value === schedule.frequency)?.[1] || schedule.frequency || "-")}</td>
                <td>${escapeHtml(schedule.group_name || "-")}</td>
                <td>${escapeHtml(formatScheduleDate(schedule.next_run_at))}</td>
                <td>${schedule.active ? chip("Aktif", "ok") : chip("Dijeda", "neutral")}</td>
                <td><div class="flex gap-2">
                  <button class="btn-secondary" type="button" data-bot-schedule-toggle="${escapeHtml(schedule.id)}" data-active="${schedule.active ? "false" : "true"}">${schedule.active ? "Jeda" : "Lanjutkan"}</button>
                </div></td>
              </tr>`).join("")}</tbody>
          </table>
        </div>` : `<div class="empty-state">${icon("event_busy")}Belum ada jadwal tersimpan.</div>`}
      </section>

      <section class="panel">
        <div class="panel-head"><div><p class="label">Agenda</p><h2>Jadwal Belum Selesai</h2>
          <p class="panel-subtle">Jadwal dianggap selesai saat ticket-nya diselesaikan (#done). Batas: akhir hari (harian), akhir minggu (mingguan), akhir bulan (bulanan dst.). Pengingat ulang dikirim sekali ke grup setelah terlambat.</p></div></div>
        <div class="flex flex-wrap gap-2 mb-3">
          ${chip(`Terlambat: ${scheduleRuns.filter((run) => run.completion === "OVERDUE").length}`, scheduleRuns.some((run) => run.completion === "OVERDUE") ? "bad" : "neutral")}
          ${chip(`Menunggu: ${scheduleRuns.filter((run) => run.status === "CREATED" && (!run.completion || run.completion === "PENDING")).length}`, "neutral")}
          ${chip(`Selesai: ${scheduleRuns.filter((run) => run.completion === "DONE").length}`, "ok")}
        </div>
        ${openScheduleRuns.length ? `<div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Jadwal</th><th>Frekuensi</th><th>Ticket</th><th>Batas</th><th>Status</th></tr></thead>
            <tbody>${openScheduleRuns.map((run) => `
              <tr>
                <td>${escapeHtml(run.schedule_name || "-")}<br><span class="text-xs text-slate-500">${escapeHtml(run.group_name || "")}</span></td>
                <td>${escapeHtml(SCHEDULE_FREQUENCIES.find(([value]) => value === run.frequency)?.[1] || run.frequency || "-")}</td>
                <td>${escapeHtml(run.ticket_id || "-")}</td>
                <td>${escapeHtml(run.due_at ? formatScheduleDate(run.due_at) : "-")}</td>
                <td>${run.completion === "OVERDUE" ? chip("Terlambat", "bad") : chip("Menunggu", "neutral")}</td>
              </tr>`).join("")}</tbody>
          </table>
        </div>` : `<div class="empty-state">${icon("task_alt")}Tidak ada jadwal yang menunggu penyelesaian.</div>`}
      </section>

      <section class="panel">
        <div class="panel-head"><div><p class="label">Riwayat</p><h2>Pelaksanaan Terbaru</h2>        <p class="panel-subtle">Maksimal 100 pelaksanaan terbaru.</p></div></div>
        ${scheduleRuns.length ? `<div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Jadwal</th><th>Waktu pelaksanaan</th><th>Grup</th><th>Ticket</th><th>Pengingat</th><th>Penyelesaian</th><th>Status</th></tr></thead>
            <tbody>${scheduleRuns.map((run) => `
              <tr>
                <td>${escapeHtml(run.schedule_name || "-")}</td>
                <td>${escapeHtml(formatScheduleDate(run.scheduled_for))}</td>
                <td>${escapeHtml(run.group_name || "-")}</td>
                <td>${escapeHtml(run.ticket_id || "-")}</td>
                <td>${escapeHtml(run.reminder_sent_at ? formatScheduleDate(run.reminder_sent_at) : "Belum dikirim")}</td>
                <td>${run.completion === "DONE" ? chip("Selesai", "ok") : run.completion === "OVERDUE" ? chip("Terlambat", "bad") : run.completion === "CANCELLED" ? chip("Dibatalkan", "neutral") : "-"}</td>
                <td>${escapeHtml(run.status || "-")}${run.last_error ? `<br><span class="text-xs text-red-600">${escapeHtml(run.last_error)}</span>` : ""}</td>
              </tr>`).join("")}</tbody>
          </table>
        </div>` : `<div class="empty-state">${icon("history")}Belum ada riwayat pelaksanaan.</div>`}
      </section>
    </div>
  `;

  const tabContent =
    visibleTab === "tickets" ? ticketsTab
      : visibleTab === "history" ? historyTab
      : visibleTab === "tokens" ? tokenPurchasesTab
      : visibleTab === "groups" ? groupsTab
      : visibleTab === "schedules" ? schedulesTab
        : visibleTab === "settings" ? settingsTab
          : visibleTab === "logs" ? logsTab : dashboardTab;

  return `
    <div class="bot-workspace">
      <section class="bot-page-header">
        <div class="bot-page-heading">
          <div>
            <p class="label">WhatsApp Bot</p>
            <h2>Bot Engineering</h2>
          </div>
          <div class="bot-page-status"><span>Status koneksi</span><span data-bot-status-badge>${renderBotStatusBadge(status, ui)}</span></div>
        </div>
        <nav class="bot-tabs" aria-label="Navigasi Bot Engineering">
          ${BOT_TABS.filter(([value]) => !["groups", "schedules", "tokens", "history"].includes(value) || isAdmin).map(
            ([value, label, iconName]) => `
            <button class="${visibleTab === value ? "active" : ""}" type="button" data-bot-tab="${value}" ${visibleTab === value ? 'aria-current="page"' : ""}>${icon(iconName)}<span>${escapeHtml(label)}</span></button>
          `,
          ).join("")}
        </nav>
      </section>

      <div data-bot-feedback-error class="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700" ${bot.error ? "" : "hidden"}>${escapeHtml(bot.error || "")}</div>
      <div data-bot-feedback-notice class="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-700" ${bot.notice ? "" : "hidden"}>${escapeHtml(bot.notice || "")}</div>

      <div class="bot-tab-content">${tabContent}</div>
    </div>
  `;
}
