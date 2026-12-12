const TICKET_STATUSES = ["BARU", "DIKERJAKAN", "MENUNGGU", "SELESAI", "DIBATALKAN"];
const TICKET_TYPES = ["COMPLAIN", "MAINTENANCE", "REPORT"];

const BOT_TABS = [
  ["dashboard", "Dashboard", "dashboard"],
  ["tickets", "Tickets", "confirmation_number"],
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
  const { escapeHtml, icon, chip } = ui;
  return `
    <article class="metric-card">
      <div class="flex items-center justify-between">${icon(iconName)}${chip(escapeHtml(label), "neutral")}</div>
      <strong>${escapeHtml(String(value ?? 0))}</strong>
      <p>${escapeHtml(label)}</p>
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
  const tokenBalance = bot.tokenBalance || { balance: null, updated_at: "" };
  const tokenBalanceDraft = bot.tokenBalanceDraft === null || bot.tokenBalanceDraft === undefined
    ? (tokenBalance.balance ?? "")
    : bot.tokenBalanceDraft;
  const tokenBalanceLowThreshold = Number(tokenBalance.low_balance_threshold) || 2_000_000;
  const hasTokenBalance = tokenBalance.balance !== null && tokenBalance.balance !== undefined;
  const tokenBalanceIsLow = hasTokenBalance && Number(tokenBalance.balance) < tokenBalanceLowThreshold;
  const googleNestIp = String(settings.googleNestIp || "").trim();
  const googleNestDevices = Array.isArray(bot.googleNestDevices) ? bot.googleNestDevices : [];
  const googleNestScanError = String(bot.googleNestScanError || "");
  const googleNestScannedAt = String(bot.googleNestScannedAt || "");
  const scheduleGroups = Array.isArray(bot.scheduleGroups) ? bot.scheduleGroups : [];
  const whatsappGroups = Array.isArray(bot.whatsappGroups) ? bot.whatsappGroups : [];
  const allowedGroupIds = new Set(Array.isArray(bot.allowedGroupIds) ? bot.allowedGroupIds : []);
  const visibleTab = isAdmin ? tab : ["groups", "schedules", "tokens"].includes(tab) ? "dashboard" : tab;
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
    <div class="grid grid-cols-1 gap-4" data-bot-dashboard-content>
      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Papan Informasi</p>
            <h2>Ringkasan Fitur Bot</h2>
            <p class="panel-subtle">Pantau tiket, pembelian token, jadwal maintenance, dan grup yang diizinkan.</p>
          </div>
        </div>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          ${dashboardFeatures.map((feature) => `
            <button class="bot-feature-card" type="button" data-bot-tab="${feature.tab}">
              <span class="bot-feature-card-icon">${icon(feature.icon)}</span>
              <span class="bot-feature-card-title">${escapeHtml(feature.title)}</span>
              <strong>${escapeHtml(feature.value)}</strong>
              <span class="bot-feature-card-detail">${escapeHtml(feature.detail)}</span>
              <span class="bot-feature-card-link">Buka ${escapeHtml(feature.title)}${icon("arrow_forward")}</span>
            </button>
          `).join("")}
        </div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Analitik</p>
            <h2>Aktivitas Bot</h2>
          </div>
        </div>
        <div class="grid grid-cols-1 gap-3 xl:grid-cols-2">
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
        <div class="bot-ticket-row" data-bot-ticket-row="${escapeHtml(ticketId)}" data-bot-search-text="${escapeHtml(searchText)}" data-bot-search-status="${escapeHtml(ticket.status || "")}" data-bot-search-type="${escapeHtml(ticket.type || "")}" style="${matches ? "" : "display:none"}">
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
                <img class="bot-ticket-thumbnail" src="${escapeHtml(photoUrl)}" alt="Foto ticket ${escapeHtml(ticketId)}" loading="lazy" decoding="async">
                ${photoUrls.length > 1 ? `<span class="bot-ticket-photo-count">+${photoUrls.length - 1}</span>` : ""}
              </span>` : ""}
          </summary>
          <div class="bot-ticket-detail-body">
            <section class="bot-ticket-content">
              <h3>Isi Ticket</h3>
              <p>${escapeHtml(ticket.content || "-")}</p>
            </section>
            ${photoUrls.length ? `
            <section class="bot-ticket-photo">
              <h3>Dokumentasi (${photoUrls.length})</h3>
              <div class="bot-ticket-photo-grid">
                ${photoUrls.map((url, index) => `
                  <a class="bot-ticket-photo-item" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">
                    <img src="${escapeHtml(url)}" alt="Dokumentasi ${index + 1} ticket ${escapeHtml(ticketId)}" loading="lazy" decoding="async">
                    <span>Foto ${index + 1}</span>
                  </a>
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
                          ${updatePhotoUrls.map((url, index) => `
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
            <dl class="bot-meta mt-3">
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
            <div class="grid grid-cols-1 gap-3 mt-4 md:grid-cols-[minmax(0,180px)_minmax(0,220px)_auto]">
              <label class="field-label">Status
                <select class="input" data-bot-ticket-status="${escapeHtml(ticketId)}">
                  ${TICKET_STATUSES.map(
                    (item) => `<option value="${item}" ${ticket.status === item ? "selected" : ""}>${escapeHtml(item)}</option>`,
                  ).join("")}
                </select>
              </label>
              <label class="field-label">PIC
                <input class="input" type="text" data-bot-ticket-pic="${escapeHtml(ticketId)}" value="${escapeHtml(ticket.pic || "")}" placeholder="Nama PIC">
              </label>
              <div class="form-actions self-end">
                <button class="btn-primary" type="button" data-bot-ticket-save="${escapeHtml(ticketId)}">${icon("save")}Simpan</button>
              </div>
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

  const tokenPurchasesTab = `
    <div class="grid grid-cols-1 gap-4">
      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Pembelian listrik prabayar</p>
            <h2>Ringkasan Pengeluaran Token</h2>
            <p class="panel-subtle">Total mencakup semua transaksi yang tercatat.</p>
          </div>
          <button class="btn-primary" type="button" data-bot-token-purchase-export>${icon("download")}Unduh Excel</button>
        </div>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
          ${renderStatTile("Transaksi", Number(tokenPurchaseSummary.count) || 0, "receipt_long", ui)}
          ${renderStatTile("Total pengeluaran", formatRupiah(tokenPurchaseSummary.totalAmount), "payments", ui)}
          ${renderStatTile("Transaksi bulan ini", Number(tokenPurchaseSummary.monthCount) || 0, "today", ui)}
          ${renderStatTile("Pengeluaran bulan ini", formatRupiah(tokenPurchaseSummary.monthAmount), "account_balance_wallet", ui)}
          <article class="metric-card token-balance-card">
            <div class="flex items-center justify-between">${icon("account_balance_wallet")}${chip("Sisa saldo", "neutral")}</div>
            <strong>${hasTokenBalance ? escapeHtml(formatRupiah(tokenBalance.balance)) : "Belum diinput"}</strong>
            <p>Pengeluaran token mengurangi saldo otomatis.</p>
            ${tokenBalanceIsLow ? `
              <p class="rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
                Saldo di bawah ${escapeHtml(formatRupiah(tokenBalanceLowThreshold))}.
              </p>
            ` : ""}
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
            <p class="panel-subtle">Terakhir ditambah: ${escapeHtml(formatDateTime(tokenBalance.updated_at))}</p>
          </article>
        </div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Riwayat transaksi</p>
            <h2>Pembelian Token</h2>
            <p class="panel-subtle">Menampilkan ${firstTokenPurchase}-${lastTokenPurchase} dari ${tokenPurchaseTotal} transaksi.</p>
          </div>
        </div>
        <form class="flex flex-col gap-2 sm:flex-row" data-bot-token-purchase-search-form>
          <input class="input" type="search" name="query" value="${escapeHtml(tokenPurchaseQuery)}" placeholder="Cari ruangan, keperluan, pengirim, atau grup">
          <button class="btn-secondary" type="submit">${icon("search")}Cari</button>
        </form>
        ${tokenPurchases.length ? `<div class="table-wrap mt-3">
          <table class="data-table">
            <thead><tr><th>Waktu</th><th>Ruangan</th><th>Nominal</th><th>Keperluan</th><th>Foto bukti</th><th>Pengirim</th><th>Grup</th></tr></thead>
            <tbody>${tokenPurchases.map((purchase) => `
              <tr>
                <td>${escapeHtml(formatDateTime(purchase.created_at))}</td>
                <td><strong>${escapeHtml(purchase.room_name || "-")}</strong></td>
                <td>${escapeHtml(formatRupiah(purchase.amount))}</td>
                <td>${escapeHtml(purchase.purpose || "-")}</td>
                <td>${purchase.photo_url ? `<a href="${escapeHtml(purchase.photo_url)}" target="_blank" rel="noopener noreferrer" aria-label="Buka foto bukti ${escapeHtml(purchase.room_name || "pembelian token")}"><img class="h-14 max-w-20 rounded border object-cover" src="${escapeHtml(purchase.photo_url)}" alt="Foto bukti ${escapeHtml(purchase.room_name || "pembelian token")}" loading="lazy" decoding="async"></a>` : `<span class="text-slate-500">-</span>`}</td>
                <td>${escapeHtml(purchase.sender || "-")}${purchase.sender_phone ? `<br><span class="text-xs text-slate-500">${escapeHtml(purchase.sender_phone)}</span>` : ""}</td>
                <td>${escapeHtml(purchase.group_name || "Chat pribadi")}</td>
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

  const groupsTab = `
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
        ${whatsappGroups.length ? `
          <div class="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            ${whatsappGroups.map((group) => `
              <label class="flex min-w-0 items-start gap-3 rounded-lg border border-slate-200 p-3">
                <input class="mt-1" type="checkbox" name="allowed_group_ids" value="${escapeHtml(group.id)}" ${allowedGroupIds.has(group.id) ? "checked" : ""}>
                <span class="min-w-0">
                  <strong class="block truncate">${escapeHtml(group.name || "Grup tanpa nama")}</strong>
                  <span class="block break-all text-xs text-slate-500">${escapeHtml(group.id)}</span>
                </span>
              </label>
            `).join("")}
          </div>
        ` : `<div class="empty-state">${icon("groups")}Belum ada grup dimuat. Pastikan WhatsApp terhubung, lalu muat ulang daftar grup.</div>`}
        <div class="form-actions">
          <button class="btn-primary" type="submit" ${whatsappGroups.length && !isBusy ? "" : "disabled"}>${icon("save")}Simpan Pilihan Grup</button>
        </div>
      </form>
    </section>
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
            <label class="field-label" data-bot-schedule-month-day>Tanggal dalam bulan
              <input class="input" type="number" name="day_of_month" min="1" max="31" value="${Number(defaultScheduleStart.slice(8, 10))}">
              <span class="text-xs text-slate-500">Jika tanggal tidak tersedia, jadwal berjalan pada hari terakhir bulan.</span>
            </label>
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
        <div class="panel-head"><div><p class="label">Riwayat</p><h2>Pelaksanaan Terbaru</h2>        <p class="panel-subtle">Maksimal 100 pelaksanaan terbaru.</p></div></div>
        ${scheduleRuns.length ? `<div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Jadwal</th><th>Waktu pelaksanaan</th><th>Grup</th><th>Ticket</th><th>Pengingat</th><th>Status</th></tr></thead>
            <tbody>${scheduleRuns.map((run) => `
              <tr>
                <td>${escapeHtml(run.schedule_name || "-")}</td>
                <td>${escapeHtml(formatScheduleDate(run.scheduled_for))}</td>
                <td>${escapeHtml(run.group_name || "-")}</td>
                <td>${escapeHtml(run.ticket_id || "-")}</td>
                <td>${escapeHtml(run.reminder_sent_at ? formatScheduleDate(run.reminder_sent_at) : "Belum dikirim")}</td>
                <td>${escapeHtml(run.status || "-")}${run.last_error ? `<br><span class="text-xs text-red-600">${escapeHtml(run.last_error)}</span>` : ""}</td>
              </tr>`).join("")}</tbody>
          </table>
        </div>` : `<div class="empty-state">${icon("history")}Belum ada riwayat pelaksanaan.</div>`}
      </section>
    </div>
  `;

  const tabContent =
    visibleTab === "tickets" ? ticketsTab
      : visibleTab === "tokens" ? tokenPurchasesTab
      : visibleTab === "groups" ? groupsTab
      : visibleTab === "schedules" ? schedulesTab
        : visibleTab === "settings" ? settingsTab
          : visibleTab === "logs" ? logsTab : dashboardTab;

  return `
    <div class="grid grid-cols-1 gap-4">
      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">WhatsApp Bot</p>
            <h2>Bot Engineering</h2>
            <p class="panel-subtle">Ringkasan operasional dan pengelolaan fitur bot WhatsApp Engineering.</p>
          </div>
        </div>
        <nav class="bot-tabs">
          ${BOT_TABS.filter(([value]) => !["groups", "schedules", "tokens"].includes(value) || isAdmin).map(
            ([value, label, iconName]) => `
            <button class="${visibleTab === value ? "active" : ""}" type="button" data-bot-tab="${value}">${icon(iconName)}<span>${escapeHtml(label)}</span></button>
          `,
          ).join("")}
        </nav>
      </section>

      <div data-bot-feedback-error class="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700" ${bot.error ? "" : "hidden"}>${escapeHtml(bot.error || "")}</div>
      <div data-bot-feedback-notice class="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-700" ${bot.notice ? "" : "hidden"}>${escapeHtml(bot.notice || "")}</div>

      ${tabContent}
    </div>
  `;
}
