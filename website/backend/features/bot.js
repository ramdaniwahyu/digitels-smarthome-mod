/**
 * Backend bot engineering.
 *
 * Bertugas:
 *  1. Membaca ticket / log / settings bot dari PocketBase
 *     (collection yang sama dengan yang ditulis service bot).
 *  2. Memproxy perintah kontrol (start / stop / restart / logout / kirim)
 *     ke service bot whatsapp-web.js.
 */

const BOT_SERVICE_URL = String(process.env.BOT_SERVICE_URL || "http://127.0.0.1:3002").replace(/\/+$/, "");
const BOT_SERVICE_TOKEN = process.env.BOT_SERVICE_TOKEN || "";

const POCKETBASE_BOT_TICKETS_COLLECTION = process.env.POCKETBASE_BOT_TICKETS_COLLECTION || "bot_tickets";
const POCKETBASE_BOT_LOGS_COLLECTION = process.env.POCKETBASE_BOT_LOGS_COLLECTION || "bot_logs";
const POCKETBASE_BOT_SETTINGS_COLLECTION = process.env.POCKETBASE_BOT_SETTINGS_COLLECTION || "bot_settings";

const BOT_TICKET_FIELDS = [
  ["ticket_id", "text"],
  ["type", "text"],
  ["status", "text"],
  ["priority", "text"],
  ["content", "text"],
  ["reporter", "text"],
  ["reporter_phone", "text"],
  ["group_id", "text"],
  ["pic", "text"],
  ["created_at", "text"],
  ["updated_at", "text"],
  ["resolution", "text"],
  ["closed_at", "text"],
  ["updated_by", "text"],
  ["message_id", "text"],
];

const BOT_LOG_FIELDS = [
  ["timestamp", "text"],
  ["sender", "text"],
  ["group_id", "text"],
  ["command", "text"],
  ["detail", "text"],
  ["ticket_id", "text"],
  ["status", "text"],
  ["pic", "text"],
  ["message_id", "text"],
];

const BOT_SETTINGS_FIELDS = [
  ["key", "text"],
  ["value", "text"],
  ["updated_at", "text"],
];

export const BOT_STATUSES = ["BARU", "DIBERJAKAN", "MENUNGGU", "SELESAI", "DIBATALKAN"];

export const BOT_TYPES = ["COMPLAIN", "MAINTENANCE", "REPORT"];

export const BOT_ALLOWED_TRANSITIONS = {
  BARU: ["DIBERJAKAN", "MENUNGGU", "SELESAI", "DIBATALKAN"],
  DIBERJAKAN: ["MENUNGGU", "SELESAI", "DIBATALKAN"],
  MENUNGGU: ["DIBERJAKAN", "SELESAI", "DIBATALKAN"],
  SELESAI: [],
  DIBATALKAN: ["BARU"],
};

function escapeFilter(value) {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function isPocketBaseNotFound(error) {
  return error?.status === 404 || error?.response?.code === 404;
}

function ticketFromRecord(record) {
  return {
    id: record.id,
    ticket_id: record.ticket_id || "",
    type: record.type || "",
    status: record.status || "BARU",
    priority: record.priority || "NORMAL",
    content: record.content || "",
    reporter: record.reporter || "",
    reporter_phone: record.reporter_phone || "",
    group_id: record.group_id || "",
    pic: record.pic || "",
    created_at: record.created_at || "",
    updated_at: record.updated_at || "",
    resolution: record.resolution || "",
    closed_at: record.closed_at || "",
    updated_by: record.updated_by || "",
    message_id: record.message_id || "",
  };
}

function logFromRecord(record) {
  return {
    id: record.id,
    timestamp: record.timestamp || "",
    sender: record.sender || "",
    group_id: record.group_id || "",
    command: record.command || "",
    detail: record.detail || "",
    ticket_id: record.ticket_id || "",
    status: record.status || "",
    pic: record.pic || "",
    message_id: record.message_id || "",
  };
}

/** Hitung statistik ticket (sama dengan perhitungan di service bot). */
export function computeBotStats(tickets) {
  const stats = {
    total: tickets.length,
    byStatus: {},
    byType: {},
    byMonth: {},
    byPic: {},
    byPriority: {},
    todayCreated: 0,
    todayClosed: 0,
    open: 0,
  };

  for (const status of BOT_STATUSES) stats.byStatus[status] = 0;
  for (const type of BOT_TYPES) stats.byType[type] = 0;
  stats.byPriority.RENDAH = 0;
  stats.byPriority.NORMAL = 0;
  stats.byPriority.TINGGI = 0;

  const today = new Date().toISOString().slice(0, 10);

  for (const ticket of tickets) {
    const status = String(ticket.status || "BARU").toUpperCase();
    const type = String(ticket.type || "").toUpperCase();
    const priority = String(ticket.priority || "NORMAL").toUpperCase();
    const pic = String(ticket.pic || "").trim() || "Unassigned";
    const created = String(ticket.created_at || "").substring(0, 10);
    const closed = String(ticket.closed_at || "").substring(0, 10);

    stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;
    stats.byType[type] = (stats.byType[type] || 0) + 1;
    stats.byPriority[priority] = (stats.byPriority[priority] || 0) + 1;
    stats.byPic[pic] = (stats.byPic[pic] || 0) + 1;

    const month = created.substring(0, 7);
    if (month) stats.byMonth[month] = (stats.byMonth[month] || 0) + 1;

    if (created === today) stats.todayCreated += 1;
    if (closed === today) stats.todayClosed += 1;
    if (status !== "SELESAI" && status !== "DIBATALKAN") stats.open += 1;
  }

  return stats;
}

export class BotBackend {
  /**
   * @param {object} app instance SmartHomeBackend (dipakai untuk akses PocketBase)
   */
  constructor(app) {
    this.app = app;
    this.available = false;
    this.lastError = "";
  }

  get pb() {
    return this.app?.pb || null;
  }

  async init() {
    if (!this.pb) {
      this.lastError = "PocketBase tidak dikonfigurasi";
      return false;
    }
    try {
      await this.app.ensurePocketBaseAuth();
      await Promise.all([
        this.app.ensurePocketBaseCollection(POCKETBASE_BOT_TICKETS_COLLECTION, BOT_TICKET_FIELDS, { listRule: "", viewRule: "" }),
        this.app.ensurePocketBaseCollection(POCKETBASE_BOT_LOGS_COLLECTION, BOT_LOG_FIELDS, { listRule: "", viewRule: "" }),
        this.app.ensurePocketBaseCollection(POCKETBASE_BOT_SETTINGS_COLLECTION, BOT_SETTINGS_FIELDS, { listRule: "", viewRule: "" }),
      ]);
      this.available = true;
      this.lastError = "";
    } catch (error) {
      this.available = false;
      this.lastError = error?.message || String(error);
      console.warn("[bot] inisialisasi backend bot gagal:", this.lastError);
    }
    return this.available;
  }

  /* ---------------- tickets ---------------- */

  async listTickets() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk data bot.");
    await this.app.ensurePocketBaseAuth();
    const records = await this.pb.collection(POCKETBASE_BOT_TICKETS_COLLECTION).getFullList({ sort: "-created_at" });
    return records.map(ticketFromRecord);
  }

  async findTicket(ticketId) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk data bot.");
    try {
      await this.app.ensurePocketBaseAuth();
      const record = await this.pb
        .collection(POCKETBASE_BOT_TICKETS_COLLECTION)
        .getFirstListItem(`ticket_id="${escapeFilter(ticketId)}"`);
      return ticketFromRecord(record);
    } catch (error) {
      if (isPocketBaseNotFound(error)) return null;
      throw error;
    }
  }

  async updateTicket(ticketId, patch) {
    if (!this.pb) return null;
    const existing = await this.findTicket(ticketId);
    if (!existing) return null;
    await this.app.ensurePocketBaseAuth();
    const record = await this.pb.collection(POCKETBASE_BOT_TICKETS_COLLECTION).update(existing.id, patch);
    return ticketFromRecord(record);
  }

  /** Ubah status ticket dari dashboard (dengan validasi transisi). */
  async changeTicketStatus(ticketId, newStatus, note = "", updatedBy = "admin") {
    const ticket = await this.findTicket(ticketId);
    if (!ticket) return { ok: false, error: "ticket_not_found" };

    const current = String(ticket.status || "BARU").toUpperCase();
    const target = String(newStatus || "").toUpperCase();

    if (!BOT_STATUSES.includes(target)) return { ok: false, error: "invalid_status" };
    if (current === target) return { ok: true, ticket, changed: false };

    const allowed = BOT_ALLOWED_TRANSITIONS[current] || [];
    if (!allowed.includes(target)) {
      return { ok: false, error: "invalid_transition", allowed };
    }

    const stamp = new Date().toISOString();
    const patch = {
      status: target,
      updated_at: stamp,
      updated_by: updatedBy,
    };
    if (target === "SELESAI" || target === "DIBATALKAN") patch.closed_at = stamp;
    if (note) patch.resolution = String(note).slice(0, 500);

    const updated = await this.updateTicket(ticket.ticket_id, patch);
    return { ok: true, ticket: updated, changed: true };
  }

  async assignTicketPic(ticketId, pic, updatedBy = "admin") {
    const ticket = await this.findTicket(ticketId);
    if (!ticket) return { ok: false, error: "ticket_not_found" };
    const updated = await this.updateTicket(ticket.ticket_id, {
      pic: String(pic || "").trim().slice(0, 80),
      updated_at: new Date().toISOString(),
      updated_by: updatedBy,
    });
    return { ok: true, ticket: updated };
  }

  async deleteTicket(ticketId) {
    if (!this.pb) return false;
    const existing = await this.findTicket(ticketId);
    if (!existing) return false;
    await this.app.ensurePocketBaseAuth();
    await this.pb.collection(POCKETBASE_BOT_TICKETS_COLLECTION).delete(existing.id);
    return true;
  }

  async listLogs(limit = 200) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk data bot.");
    await this.app.ensurePocketBaseAuth();
    const records = await this.pb
      .collection(POCKETBASE_BOT_LOGS_COLLECTION)
      .getFullList({ sort: "-timestamp", perPage: Math.min(Number(limit) || 200, 500) });
    return records.map(logFromRecord);
  }

  /* ---------------- settings ---------------- */

  async getSettings() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk pengaturan bot.");
    await this.app.ensurePocketBaseAuth();
    const records = await this.pb.collection(POCKETBASE_BOT_SETTINGS_COLLECTION).getFullList();
    const settings = {};
    for (const record of records) {
      if (!record.key) continue;
      try {
        settings[record.key] = JSON.parse(record.value);
      } catch {
        settings[record.key] = record.value;
      }
    }
    return settings;
  }

  async saveSettings(patch) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk pengaturan bot.");
    await this.app.ensurePocketBaseAuth();
    const stamp = new Date().toISOString();
    for (const [key, value] of Object.entries(patch || {})) {
      const serialized = JSON.stringify(value);
      let existing = null;
      try {
        existing = await this.pb
          .collection(POCKETBASE_BOT_SETTINGS_COLLECTION)
          .getFirstListItem(`key="${escapeFilter(key)}"`);
      } catch (error) {
        if (!isPocketBaseNotFound(error)) throw error;
      }
      if (existing) {
        await this.pb.collection(POCKETBASE_BOT_SETTINGS_COLLECTION).update(existing.id, {
          value: serialized,
          updated_at: stamp,
        });
      } else {
        await this.pb.collection(POCKETBASE_BOT_SETTINGS_COLLECTION).create({
          key,
          value: serialized,
          updated_at: stamp,
        });
      }
    }
    return this.getSettings();
  }

  /* ---------------- proxy ke service bot ---------------- */

  async botService(path, options = {}) {
    const headers = { "Content-Type": "application/json" };
    if (BOT_SERVICE_TOKEN) headers["x-bot-token"] = BOT_SERVICE_TOKEN;

    try {
      const response = await fetch(`${BOT_SERVICE_URL}${path}`, {
        ...options,
        headers: { ...headers, ...(options.headers || {}) },
      });
      const text = await response.text();
      const data = text ? JSON.parse(text) : {};
      if (!response.ok) {
        return { ok: false, error: data.error || `HTTP ${response.status}`, status: response.status };
      }
      return { ok: true, ...data };
    } catch (error) {
      return {
        ok: false,
        error: `Service bot tidak bisa dihubungi (${BOT_SERVICE_URL}): ${error.message}`,
        offline: true,
      };
    }
  }

  async status() {
    const result = await this.botService("/bot/status");
    if (!result.ok) {
      return {
        available: false,
        state: "UNAVAILABLE",
        error: result.error,
        service_url: BOT_SERVICE_URL,
        module_available: false,
        qr: "",
        phone: "",
        push_name: "",
        connected_at: "",
        last_error: result.error,
        last_message_at: "",
        received_count: 0,
      };
    }
    return { available: true, ...result };
  }

  async control(action, payload = {}) {
    const allowed = ["start", "stop", "restart", "logout"];
    if (!allowed.includes(action)) return { ok: false, error: "unknown_action" };
    return this.botService(`/bot/${action}`, { method: "POST", body: JSON.stringify(payload) });
  }

  async sendMessage(chatId, text) {
    return this.botService("/bot/send", {
      method: "POST",
      body: JSON.stringify({ chatId, text }),
    });
  }
}

export default BotBackend;
