import PocketBase from "pocketbase";
import { BOT_CONFIG, nowLocal, yearKey } from "./commands.js";
import config from "./config.js";

const TICKET_FIELDS = [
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

const LOG_FIELDS = [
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

const SETTINGS_FIELDS = [
  ["key", "text"],
  ["value", "text"],
  ["updated_at", "text"],
];

function pbField(field) {
  const [name, type] = field;
  return { name, type, required: false, hidden: false, presentable: false };
}

function collectionBody(name, fields) {
  return {
    name,
    type: "base",
    system: false,
    fields: fields.map(pbField),
    indexes: [],
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
  };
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

/**
 * Repository bot berbasis PocketBase.
 *
 * Semua data ticket, log, dan pengaturan bot disimpan di PocketBase
 * supaya bisa dibaca langsung oleh website backend (dashboard + halaman
 * publik "Data Masuk") tanpa perlu bridge tambahan.
 */
export class BotStore {
  constructor() {
    this.pb = config.pocketbaseUrl ? new PocketBase(config.pocketbaseUrl) : null;
    this.ticketsCollection = config.ticketsCollection;
    this.logsCollection = config.logsCollection;
    this.settingsCollection = config.settingsCollection;
    this.ready = false;
  }

  get available() {
    return Boolean(this.pb);
  }

  async init() {
    if (!this.pb) {
      console.warn("[bot] PocketBase tidak dikonfigurasi - bot berjalan tanpa penyimpanan");
      return false;
    }
    this.pb.autoCancellation(false);
    await this.ensureAuth();
    await this.ensureCollections();
    this.ready = true;
    console.log("[bot] PocketBase siap:", config.pocketbaseUrl);
    return true;
  }

  async ensureAuth() {
    if (!this.pb) return false;
    if (this.pb.authStore.isValid) return true;
    if (!config.pocketbaseEmail || !config.pocketbasePassword) {
      console.warn("[bot] POCKETBASE_EMAIL / PASSWORD kosong");
      return false;
    }
    let lastError = null;
    for (const collection of ["users", "_superusers"]) {
      try {
        await this.pb.collection(collection).authWithPassword(config.pocketbaseEmail, config.pocketbasePassword);
        return true;
      } catch (error) {
        lastError = error;
      }
    }
    console.warn("[bot] auth PocketBase gagal:", lastError?.message || lastError);
    return false;
  }

  async ensureCollection(name, fields) {
    try {
      const collection = await this.pb.collections.getOne(name);
      const current = collection.fields || collection.schema || [];
      const names = new Set(current.map((f) => f.name));
      const missing = fields.map(pbField).filter((f) => !names.has(f.name));
      if (missing.length) {
        await this.pb.collections.update(collection.id, { fields: [...current, ...missing] });
        console.log(`[bot] field baru ditambahkan ke ${name}:`, missing.map((f) => f.name).join(", "));
      }
      return collection;
    } catch {
      const created = await this.pb.collections.create(collectionBody(name, fields));
      console.log(`[bot] collection dibuat: ${name}`);
      return created;
    }
  }

  async ensureCollections() {
    if (!this.pb) return;
    await Promise.all([
      this.ensureCollection(this.ticketsCollection, TICKET_FIELDS),
      this.ensureCollection(this.logsCollection, LOG_FIELDS),
      this.ensureCollection(this.settingsCollection, SETTINGS_FIELDS),
    ]);
  }

  /* ---------------- Tickets ---------------- */

  async listTickets() {
    if (!this.pb) return [];
    try {
      const records = await this.pb.collection(this.ticketsCollection).getFullList({ sort: "created_at" });
      return records.map(ticketFromRecord);
    } catch (error) {
      console.warn("[bot] listTickets gagal:", error.message);
      return [];
    }
  }

  async findTicket(ticketId) {
    if (!this.pb) return null;
    try {
      const record = await this.pb
        .collection(this.ticketsCollection)
        .getFirstListItem(`ticket_id="${escapeFilter(ticketId)}"`);
      return ticketFromRecord(record);
    } catch {
      return null;
    }
  }

  async createTicket(ticket) {
    if (!this.pb) return null;
    const record = await this.pb.collection(this.ticketsCollection).create(ticket);
    return ticketFromRecord(record);
  }

  async updateTicket(ticketId, patch) {
    if (!this.pb) return null;
    const existing = await this.findTicket(ticketId);
    if (!existing) return null;
    const record = await this.pb.collection(this.ticketsCollection).update(existing.id, patch);
    return ticketFromRecord(record);
  }

  /** Nomor ticket berikutnya: PREFIX-YYYY-0001 */
  async nextTicketId(type) {
    const prefix = BOT_CONFIG.TICKET_PREFIX[type] || "TKT";
    const head = `${prefix}-${yearKey()}-`;
    const tickets = await this.listTickets();
    let max = 0;
    for (const ticket of tickets) {
      const id = String(ticket.ticket_id || "");
      if (!id.startsWith(head)) continue;
      const number = parseInt(id.slice(head.length).replace(/\D/g, ""), 10);
      if (!Number.isNaN(number) && number > max) max = number;
    }
    return `${head}${String(max + 1).padStart(4, "0")}`;
  }

  /* ---------------- Logs ---------------- */

  async appendLog(entry) {
    if (!this.pb) return null;
    try {
      const record = await this.pb.collection(this.logsCollection).create(entry);
      return logFromRecord(record);
    } catch (error) {
      console.warn("[bot] appendLog gagal:", error.message);
      return null;
    }
  }

  async listLogs(limit = 200) {
    if (!this.pb) return [];
    try {
      const records = await this.pb
        .collection(this.logsCollection)
        .getFullList({ sort: "-timestamp", perPage: Math.min(Number(limit) || 200, 500) });
      return records.map(logFromRecord);
    } catch (error) {
      console.warn("[bot] listLogs gagal:", error.message);
      return [];
    }
  }

  /* ---------------- Settings ---------------- */

  async getSettings() {
    const defaults = { ...BOT_CONFIG.DEFAULT_SETTINGS };
    if (!this.pb) return defaults;
    try {
      const records = await this.pb.collection(this.settingsCollection).getFullList();
      const merged = { ...defaults };
      for (const record of records) {
        if (!record.key) continue;
        try {
          merged[record.key] = JSON.parse(record.value);
        } catch {
          merged[record.key] = record.value;
        }
      }
      return merged;
    } catch (error) {
      console.warn("[bot] getSettings gagal:", error.message);
      return defaults;
    }
  }

  async saveSettings(patch) {
    if (!this.pb) return this.getSettings();
    const stamp = nowLocal();
    for (const [key, value] of Object.entries(patch || {})) {
      const serialized = JSON.stringify(value);
      try {
        const existing = await this.pb
          .collection(this.settingsCollection)
          .getFirstListItem(`key="${escapeFilter(key)}"`);
        await this.pb.collection(this.settingsCollection).update(existing.id, {
          value: serialized,
          updated_at: stamp,
        });
      } catch {
        try {
          await this.pb.collection(this.settingsCollection).create({ key, value: serialized, updated_at: stamp });
        } catch (error) {
          console.warn(`[bot] simpan setting ${key} gagal:`, error.message);
        }
      }
    }
    return this.getSettings();
  }
}

/** Escape nilai untuk filter PocketBase. */
export function escapeFilter(value) {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export default BotStore;
