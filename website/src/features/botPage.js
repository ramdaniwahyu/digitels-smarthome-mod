const TICKET_STATUSES = ["BARU", "DIBERJAKAN", "MENUNGGU", "SELESAI", "DIBATALKAN"];
const TICKET_TYPES = ["COMPLAIN", "MAINTENANCE", "REPORT"];

const BOT_TABS = [
  ["dashboard", "Dashboard", "dashboard"],
  ["tickets", "Tickets", "confirmation_number"],
  ["settings", "Pengaturan", "settings"],
  ["logs", "Log", "receipt_long"],
];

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

const TICKET_STATUS_VARIANT = {
  BARU: "neutral",
  DIBERJAKAN: "warn",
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

function countOf(source, key) {
  const bucket = source && typeof source[key] === "object" ? source[key] : {};
  return Number(bucket[key] || 0);
}

function topEntries(source, limit) {
  const bucket = source && typeof source === "object" ? source : {};
  return Object.entries(bucket)
    .map(([name, value]) => [name, Number(value) || 0])
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);
}

function filterTickets(tickets, query, statusFilter, typeFilter) {
  const needle = String(query || "").trim().toLowerCase();
  return (tickets || []).filter((ticket) => {
    if (statusFilter && ticket.status !== statusFilter) return false;
    if (typeFilter && ticket.type !== typeFilter) return false;
    if (!needle) return true;
    const haystack = [ticket.ticket_id, ticket.content, ticket.reporter, ticket.pic]
      .map((item) => String(item || "").toLowerCase())
      .join(" ");
    return haystack.includes(needle);
  });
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
  const logs = bot.logs || [];
  const tab = bot.tab || "dashboard";
  const query = bot.query || "";
  const statusFilter = bot.statusFilter || "";
  const typeFilter = bot.typeFilter || "";
  const sendForm = bot.sendForm || {};

  const stateName = status.state || "DISCONNECTED";
  const stateVariant = BOT_STATE_VARIANT[stateName] || "neutral";
  const isDown = stateName === "DISCONNECTED" || stateName === "UNAVAILABLE";
  const isReady = stateName === "READY";
  const visibleTickets = filterTickets(tickets, query, statusFilter, typeFilter);
  const visibleLogs = logs
    .slice()
    .sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime())
    .slice(0, 200);

  const dashboardTab = `
    <div class="grid grid-cols-1 gap-4">
      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Session</p>
            <h2>Status Koneksi Bot</h2>
            <p class="panel-subtle">whatsapp-web.js · ${escapeHtml(stateName)}</p>
          </div>
          ${chip(escapeHtml(stateName), stateVariant)}
        </div>
        ${status.last_error ? `<div class="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">${escapeHtml(status.last_error)}</div>` : ""}
        <dl class="bot-meta">
          <dt>State</dt><dd>${escapeHtml(stateName)}</dd>
          <dt>Nomor HP</dt><dd>${escapeHtml(status.phone || "-")}</dd>
          <dt>Push Name</dt><dd>${escapeHtml(status.push_name || "-")}</dd>
          <dt>Terhubung</dt><dd>${escapeHtml(formatDateTime(status.connected_at))}</dd>
          <dt>Pesan Terakhir</dt><dd>${escapeHtml(formatDateTime(status.last_message_at))}</dd>
          <dt>Pesan Diterima</dt><dd>${escapeHtml(String(status.received_count ?? 0))}</dd>
          <dt>Modul Bot</dt><dd>${status.module_available ? "Tersedia" : "Tidak tersedia"}</dd>
        </dl>
        <div class="form-actions mt-4">
          <button class="btn-primary" type="button" data-bot-action="start" ${isReady ? "disabled" : ""}>${icon("play_arrow")}Start</button>
          <button class="btn-secondary" type="button" data-bot-action="stop" ${isDown ? "disabled" : ""}>${icon("stop")}Stop</button>
          <button class="btn-secondary" type="button" data-bot-action="restart" ${isDown ? "disabled" : ""}>${icon("restart_alt")}Restart</button>
          <button class="btn-secondary" type="button" data-bot-action="logout" ${isDown ? "disabled" : ""}>${icon("logout")}Logout</button>
          <button class="btn-secondary" type="button" data-bot-action="reload">${icon("refresh")}Reload</button>
        </div>
      </section>

      ${status.state === "AUTH_REQUIRED" && status.qr ? `
        <section class="panel">
          <div class="panel-head">
            <div>
              <p class="label">Pairing</p>
              <h2>Scan QR WhatsApp</h2>
              <p class="panel-subtle">Buka WhatsApp di HP → Perangkat Tertaut → Tautkan Perangkat → pindai QR ini</p>
            </div>
          </div>
          <img src="${escapeHtml(status.qr)}" alt="QR pairing WhatsApp" class="bot-qr-image">
        </section>
      ` : ""}

      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Ringkasan</p>
            <h2>Statistik Ticket</h2>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-4 md:grid-cols-4">
          ${renderStatTile("Total Ticket", stats.total ?? 0, "confirmation_number", ui)}
          ${renderStatTile("Open", stats.open ?? 0, "pending_actions", ui)}
          ${renderStatTile("Ticket Hari Ini", stats.todayCreated ?? 0, "today", ui)}
          ${renderStatTile("Closed Hari Ini", stats.todayClosed ?? 0, "task_alt", ui)}
          ${renderStatTile("Komplain", countOf(stats.byType, "COMPLAIN"), "report", ui)}
          ${renderStatTile("Maintenance", countOf(stats.byType, "MAINTENANCE"), "build", ui)}
          ${renderStatTile("Laporan", countOf(stats.byType, "REPORT"), "description", ui)}
          ${renderStatTile("Prioritas Tinggi", countOf(stats.byPriority, "TINGGI"), "priority_high", ui)}
        </div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Penanggung Jawab</p>
            <h2>Top PIC</h2>
          </div>
        </div>
        ${
          topEntries(stats.byPic, 5).length
            ? `<dl class="bot-meta">${topEntries(stats.byPic, 5)
                .map(([pic, total]) => `<dt>${escapeHtml(pic || "-")}</dt><dd>${escapeHtml(String(total))} ticket</dd>`)
                .join("")}</dl>`
            : `<div class="empty-state">${icon("group")}Belum ada data PIC.</div>`
        }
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
          <span class="panel-subtle">${escapeHtml(String(visibleTickets.length))} dari ${escapeHtml(String(tickets.length))} ticket</span>
        </div>
        <form class="grid grid-cols-1 gap-3 md:grid-cols-[1fr_auto]" data-bot-search-form>
          <label class="field-label">Kata Kunci
            <input class="input" type="search" name="query" value="${escapeHtml(query)}" placeholder="ticket_id, isi, pengirim, PIC">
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

      ${
        visibleTickets.length
          ? visibleTickets
              .map(
                (ticket) => `
        <section class="panel" data-bot-ticket="${escapeHtml(ticket.ticket_id || "")}">
          <div class="panel-head">
            <div>
              <p class="label">${escapeHtml(ticket.ticket_id || "-")}</p>
              <h2>${escapeHtml(ticket.ticket_id || "Ticket")}</h2>
              <p class="panel-subtle">${escapeHtml(ticket.type || "-")} · ${escapeHtml(ticket.priority || "-")}</p>
            </div>
            <div class="flex flex-wrap gap-2">
              ${chip(escapeHtml(ticket.type || "-"), TICKET_TYPE_VARIANT[ticket.type] || "neutral")}
              ${chip(escapeHtml(ticket.status || "-"), TICKET_STATUS_VARIANT[ticket.status] || "neutral")}
              ${chip(escapeHtml(ticket.priority || "-"), PRIORITY_VARIANT[ticket.priority] || "neutral")}
            </div>
          </div>
          <p class="text-sm">${escapeHtml(ticket.content || "-")}</p>
          <dl class="bot-meta mt-3">
            <dt>Pelapor</dt><dd>${escapeHtml(ticket.reporter || "-")}</dd>
            <dt>No. HP</dt><dd>${escapeHtml(ticket.reporter_phone || "-")}</dd>
            <dt>Grup</dt><dd>${escapeHtml(ticket.group_id || "-")}</dd>
            <dt>PIC</dt><dd>${escapeHtml(ticket.pic || "-")}</dd>
            <dt>Dibuat</dt><dd>${escapeHtml(formatDateTime(ticket.created_at))}</dd>
            <dt>Diperbarui</dt><dd>${escapeHtml(formatDateTime(ticket.updated_at))}</dd>
            ${ticket.resolution ? `<dt>Resolusi</dt><dd>${escapeHtml(ticket.resolution)}</dd>` : ""}
          </dl>
          <div class="grid grid-cols-1 gap-3 mt-4 md:grid-cols-[minmax(0,180px)_minmax(0,220px)_auto]">
            <label class="field-label">Status
              <select class="input" data-bot-ticket-status="${escapeHtml(ticket.ticket_id || "")}">
                ${TICKET_STATUSES.map(
                  (item) => `<option value="${item}" ${ticket.status === item ? "selected" : ""}>${escapeHtml(item)}</option>`,
                ).join("")}
              </select>
            </label>
            <label class="field-label">PIC
              <input class="input" type="text" data-bot-ticket-pic="${escapeHtml(ticket.ticket_id || "")}" value="${escapeHtml(ticket.pic || "")}" placeholder="Nama PIC">
            </label>
            <div class="form-actions self-end">
              <button class="btn-primary" type="button" data-bot-ticket-save="${escapeHtml(ticket.ticket_id || "")}">${icon("save")}Simpan</button>
            </div>
          </div>
        </section>
      `,
              )
              .join("")
          : `<div class="empty-state">${icon("search_off")}Tidak ada ticket yang cocok dengan filter.</div>`
      }
    </div>
  `;

  const settingsTab = `
    <div class="grid grid-cols-1 gap-4">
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
      ${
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
      }
    </section>
  `;

  const tabContent =
    tab === "tickets" ? ticketsTab : tab === "settings" ? settingsTab : tab === "logs" ? logsTab : dashboardTab;

  return `
    <div class="grid grid-cols-1 gap-4">
      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">WhatsApp Bot</p>
            <h2>Bot Engineering</h2>
            <p class="panel-subtle">Kontrol & konfigurasi bot WhatsApp Engineering (whatsapp-web.js)</p>
          </div>
          ${chip(escapeHtml(stateName), stateVariant)}
        </div>
        <nav class="bot-tabs">
          ${BOT_TABS.map(
            ([value, label, iconName]) => `
            <button class="${tab === value ? "active" : ""}" type="button" data-bot-tab="${value}">${icon(iconName)}<span>${escapeHtml(label)}</span></button>
          `,
          ).join("")}
        </nav>
      </section>

      ${bot.error ? `<div class="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">${escapeHtml(bot.error)}</div>` : ""}
      ${bot.notice ? `<div class="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-700">${escapeHtml(bot.notice)}</div>` : ""}

      ${tabContent}
    </div>
  `;
}
