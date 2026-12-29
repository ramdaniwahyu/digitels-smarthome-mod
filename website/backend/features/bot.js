/**
 * Backend bot engineering.
 *
 * Bertugas:
 *  1. Membaca ticket / log / settings bot dari PocketBase
 *     (collection yang sama dengan yang ditulis service bot).
 *  2. Memproxy perintah kontrol (start / stop / restart / logout / kirim)
 *     ke service bot whatsapp-web.js.
 */

import { normalizeScheduleInput } from "../../bot/shared/bot-schedules.js";
import { makeXlsxBlob } from "../../bot/shared/xlsx.js";
import sharp from "sharp";

const BOT_SERVICE_URL = String(process.env.BOT_SERVICE_URL || "http://127.0.0.1:3002").replace(/\/+$/, "");
const BOT_SERVICE_TOKEN = process.env.BOT_SERVICE_TOKEN || "";

const POCKETBASE_BOT_TICKETS_COLLECTION = process.env.POCKETBASE_BOT_TICKETS_COLLECTION || "bot_tickets";
const POCKETBASE_BOT_LOGS_COLLECTION = process.env.POCKETBASE_BOT_LOGS_COLLECTION || "bot_logs";
const POCKETBASE_BOT_SETTINGS_COLLECTION = process.env.POCKETBASE_BOT_SETTINGS_COLLECTION || "bot_settings";
const POCKETBASE_BOT_SCHEDULES_COLLECTION = "bot_schedules";
const POCKETBASE_BOT_SCHEDULE_RUNS_COLLECTION = "bot_schedule_runs";
const POCKETBASE_BOT_TOKEN_PURCHASES_COLLECTION = "bot_token_purchases";
const POCKETBASE_BOT_TOKEN_BALANCE_COLLECTION = "bot_token_balance";
const BOT_TIMEZONE = process.env.BOT_TIMEZONE || "Asia/Makassar";
const MAX_TICKET_PHOTOS = 20;
const BOT_TOKEN_BALANCE_LOW_THRESHOLD = 2_000_000;
const TOKEN_ALERT_DEFAULT_THRESHOLD = 6_000_000;
const TOKEN_ALERT_MAX_RECIPIENTS = 20;
const TOKEN_ALERT_INTERVAL_MS = 60_000;
const TOKEN_PHOTO_MAX_BYTES = 8 * 1024 * 1024;

function tokenInputError(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function tokenInteger(value, label, min = 0) {
  const raw = typeof value === "string" ? value.trim() : value;
  const number = typeof raw === "number" || (typeof raw === "string" && /^\d+$/.test(raw))
    ? Number(raw) : NaN;
  if (!Number.isSafeInteger(number) || number < min) {
    throw tokenInputError(`${label} harus berupa bilangan rupiah bulat ${min ? "lebih dari nol" : "yang tidak negatif"}.`);
  }
  return number;
}

function tokenPurchaseSnapshot(record) {
  return {
    room_name: String(record.room_name || ""),
    amount: Number(record.amount),
    admin_fee: Number(record.admin_fee || 0),
    purpose: String(record.purpose || ""),
    created_at: String(record.created_at || ""),
    photo: String((Array.isArray(record.photo) ? record.photo[0] : record.photo) || ""),
  };
}

async function tokenPhoto(dataUrl) {
  const match = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match || match[2].length % 4 !== 0) throw tokenInputError("Foto harus berupa JPEG, PNG, WebP, atau GIF yang valid.");
  const bytes = Buffer.from(match[2], "base64");
  if (!bytes.length || bytes.length > TOKEN_PHOTO_MAX_BYTES || bytes.toString("base64") !== match[2]) {
    throw tokenInputError("Foto kosong, tidak valid, atau lebih besar dari 8 MB.");
  }
  let metadata;
  try {
    metadata = await sharp(bytes, { limitInputPixels: 40_000_000 }).metadata();
    await sharp(bytes, { limitInputPixels: 40_000_000 }).resize(1, 1).toBuffer();
  } catch {
    throw tokenInputError("Foto tidak dapat dibaca sebagai gambar.");
  }
  const formats = { "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
  if (metadata.format !== formats[match[1]]) throw tokenInputError("Jenis foto tidak sesuai dengan isi file.");
  return { bytes, type: match[1], extension: formats[match[1]] === "jpeg" ? "jpg" : formats[match[1]] };
}

export function normalizeTokenAlertConfig(input = {}) {
  const threshold = Number(input.threshold ?? TOKEN_ALERT_DEFAULT_THRESHOLD);
  if (!Number.isSafeInteger(threshold) || threshold < 0) {
    const error = new Error("Batas saldo harus berupa bilangan rupiah bulat yang tidak negatif.");
    error.statusCode = 400;
    throw error;
  }
  const rawRecipients = Array.isArray(input.recipients) ? input.recipients : [];
  const seen = new Set();
  const recipients = [];
  for (const item of rawRecipients) {
    const id = String(item?.id || "").trim();
    if (!/^\d{5,20}@c\.us$/.test(id)) {
      const error = new Error("Penerima harus berupa kontak WhatsApp yang valid.");
      error.statusCode = 400;
      throw error;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    recipients.push({ id, name: String(item?.name || "").trim().slice(0, 80) });
  }
  if (recipients.length > TOKEN_ALERT_MAX_RECIPIENTS) {
    const error = new Error(`Maksimal ${TOKEN_ALERT_MAX_RECIPIENTS} penerima notifikasi.`);
    error.statusCode = 400;
    throw error;
  }
  return {
    enabled: input.enabled === true,
    threshold,
    recipients,
    notified: input.notified === true,
    notified_at: String(input.notified_at || ""),
  };
}

const BOT_TICKET_FIELDS = [
  ["ticket_id", "text"],
  ["type", "text"],
  ["status", "text"],
  ["priority", "text"],
  ["content", "text"],
  ["reporter", "text"],
  ["reporter_phone", "text"],
  ["group_id", "text"],
  ["group_name", "text"],
  ["pic", "text"],
  ["created_at", "text"],
  ["updated_at", "text"],
  ["resolution", "text"],
  ["updates", "text"],
  ["progress_updates", "text"],
  ["closed_at", "text"],
  ["updated_by", "text"],
  ["message_id", "text"],
  ["source_sender_id", "text"],
  { name: "source_message", type: "text", max: 1000000 },
  ["source_recorded_at", "text"],
  ["schedule_run_id", "text"],
  {
    name: "photo",
    type: "file",
    maxSelect: 1,
    maxSize: 30 * 1024 * 1024,
    mimeTypes: ["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4"],
    protected: false,
  },
  {
    name: "photos",
    type: "file",
    maxSelect: MAX_TICKET_PHOTOS,
    maxSize: 30 * 1024 * 1024,
    mimeTypes: ["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4"],
    protected: false,
  },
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

const BOT_SCHEDULE_FIELDS = [
  ["name", "text"],
  ["description", "text"],
  ["frequency", "text"],
  ["weekdays", "text"],
  ["day_of_month", "number"],
  ["month_end", "text"],
  ["start_at", "text"],
  ["group_id", "text"],
  ["group_name", "text"],
  ["reminder_minutes", "number"],
  ["active", "bool"],
  ["next_run_at", "text"],
  ["last_run_at", "text"],
  ["last_ticket_id", "text"],
  ["created_by", "text"],
  ["created_at", "text"],
  ["updated_at", "text"],
];

const BOT_SCHEDULE_RUN_FIELDS = [
  ["run_key", "text"],
  ["schedule_id", "text"],
  ["schedule_name", "text"],
  ["description", "text"],
  ["frequency", "text"],
  ["group_id", "text"],
  ["group_name", "text"],
  ["scheduled_for", "text"],
  ["reminder_minutes", "number"],
  ["reminder_status", "text"],
  ["reminder_claimed_at", "text"],
  ["reminder_sent_at", "text"],
  ["ticket_id", "text"],
  ["status", "text"],
  ["due_at", "text"],
  ["completion", "text"],
  ["completed_at", "text"],
  ["overdue_notified_at", "text"],
  ["last_error", "text"],
  ["created_at", "text"],
  ["updated_at", "text"],
];

const BOT_TOKEN_PURCHASE_FIELDS = [
  ["room_name", "text"],
  ["amount", "number"],
  ["amount_raw", "text"],
  ["admin_fee", "number"],
  ["purpose", "text"],
  ["sender", "text"],
  ["sender_phone", "text"],
  ["group_id", "text"],
  ["group_name", "text"],
  ["message_id", "text"],
  ["created_at", "text"],
  {
    name: "photo",
    type: "file",
    maxSelect: 1,
    maxSize: 8 * 1024 * 1024,
    mimeTypes: ["image/jpeg", "image/png", "image/webp", "image/gif"],
    protected: false,
  },
];

const BOT_TOKEN_BALANCE_FIELDS = [
  ["key", "text"],
  ["balance", "number"],
  ["spent_at_credit", "number"],
  ["adjustment_mode", "bool"],
  ["admin_fee", "number"],
  ["alert_config", "text"],
  ["updated_at", "text"],
];

export const BOT_STATUSES = ["BARU", "DIKERJAKAN", "MENUNGGU", "SELESAI", "DIBATALKAN"];

export const BOT_TYPES = ["COMPLAIN", "MAINTENANCE", "REPORT"];
export const BOT_TICKET_PAGE_SIZE = 10;
const PUBLIC_TICKET_PAGE_SIZE = 50;
const BOT_TICKET_EXPORT_PAGE_SIZE = 200;
export const BOT_TOKEN_PURCHASE_PAGE_SIZE = 10;
const BOT_TOKEN_PURCHASE_EXPORT_PAGE_SIZE = 200;
const BOT_STATS_CACHE_MS = 60_000;
const BOT_TICKET_SEARCH_FIELDS = [
  "ticket_id", "type", "status", "priority", "content", "updates", "reporter",
  "reporter_phone", "group_name", "group_id", "pic", "resolution", "updated_by",
];
const BOT_TOKEN_PURCHASE_SEARCH_FIELDS = [
  "room_name", "purpose", "sender", "sender_phone", "group_name", "group_id", "amount_raw",
];

export const BOT_ALLOWED_TRANSITIONS = {
  BARU: ["DIKERJAKAN", "MENUNGGU", "SELESAI", "DIBATALKAN"],
  DIKERJAKAN: ["MENUNGGU", "SELESAI", "DIBATALKAN"],
  MENUNGGU: ["DIKERJAKAN", "SELESAI", "DIBATALKAN"],
  SELESAI: [],
  DIBATALKAN: ["BARU"],
};

function escapeFilter(value) {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function isPocketBaseNotFound(error) {
  return error?.status === 404 || error?.response?.code === 404;
}

function normalizeBotStatus(value) {
  const status = String(value || "BARU").trim().toUpperCase();
  return status === "DIBERJAKAN" ? "DIKERJAKAN" : status;
}

function buildTokenPurchaseFilter(query = "") {
  const terms = String(query || "").trim().slice(0, 120).split(/\s+/).filter(Boolean).slice(0, 10);
  return terms
    .map((term) => `(${BOT_TOKEN_PURCHASE_SEARCH_FIELDS.map((field) => `${field} ~ "${escapeFilter(term)}"`).join(" || ")})`)
    .join(" && ");
}

function monthKeyAtTimezone(value, timezone) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value || "";
  const month = parts.find((part) => part.type === "month")?.value || "";
  return year && month ? `${year}-${month}` : "";
}

function buildTicketFilter({ query = "", status = "", type = "" } = {}) {
  const filterParts = [];
  const rawStatus = String(status || "").trim();
  const normalizedStatus = rawStatus ? normalizeBotStatus(rawStatus) : "";
  const normalizedType = String(type || "").trim().toUpperCase();
  if (BOT_STATUSES.includes(normalizedStatus)) {
    filterParts.push(normalizedStatus === "DIKERJAKAN"
      ? '(status = "DIKERJAKAN" || status = "DIBERJAKAN")'
      : `status = "${escapeFilter(normalizedStatus)}"`);
  }
  if (BOT_TYPES.includes(normalizedType)) {
    filterParts.push(`type = "${escapeFilter(normalizedType)}"`);
  }

  const terms = String(query || "").trim().slice(0, 120).split(/\s+/).filter(Boolean).slice(0, 10);
  for (const term of terms) {
    filterParts.push(`(${BOT_TICKET_SEARCH_FIELDS.map((field) => `${field} ~ "${escapeFilter(term)}"`).join(" || ")})`);
  }
  return filterParts.join(" && ");
}

function progressUpdates(value) {
  if (!value) return [];
  const parsed = Array.isArray(value) ? value : JSON.parse(String(value));
  if (!Array.isArray(parsed)) throw new Error("Riwayat progress ticket tidak valid.");
  return parsed.map((item) => ({
    id: String(item?.id || ""),
    kind: item?.kind === "completion" ? "completion" : "progress",
    note: String(item?.note || ""),
    author: String(item?.author || ""),
    created_at: String(item?.created_at || ""),
    photos: [...new Set((Array.isArray(item?.photos) ? item.photos : [])
      .filter((name) => typeof name === "string" && name.trim())
      .map((name) => name.trim()))],
  }));
}

function storedPhotoName(fileName, storedFiles) {
  if (storedFiles.includes(fileName)) return fileName;
  const extensionIndex = fileName.lastIndexOf(".");
  if (extensionIndex < 1) return fileName;
  const prefix = `${fileName.slice(0, extensionIndex)}_`;
  const extension = fileName.slice(extensionIndex).toLowerCase();
  return storedFiles.find((storedFile) =>
    storedFile.startsWith(prefix) && storedFile.slice(storedFile.lastIndexOf(".")).toLowerCase() === extension,
  ) || fileName;
}

function ticketFromRecord(record) {
  const photoValues = [
    ...(Array.isArray(record.photos) ? record.photos : [record.photos]),
    record.photo,
  ];
  const photos = [...new Set(photoValues.filter((name) => typeof name === "string" && name.trim()).map((name) => name.trim()))];
  return {
    id: record.id,
    ticket_id: record.ticket_id || "",
    type: record.type || "",
    status: normalizeBotStatus(record.status),
    priority: record.priority || "NORMAL",
    content: record.content || "",
    reporter: record.reporter || "",
    reporter_phone: record.reporter_phone || "",
    group_id: record.group_id || "",
    group_name: record.group_name || "",
    pic: record.pic || "",
    created_at: record.created_at || "",
    updated_at: record.updated_at || "",
    resolution: record.resolution || "",
    updates: record.updates || "",
    progress_updates: progressUpdates(record.progress_updates),
    closed_at: record.closed_at || "",
    updated_by: record.updated_by || "",
    message_id: record.message_id || "",
    schedule_run_id: record.schedule_run_id || "",
    photo: record.photo || "",
    photos,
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
    const status = normalizeBotStatus(ticket.status);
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
    this.statsCache = null;
    this.publicTicketStatsCache = null;
    this.tokenPurchaseSummaryCache = null;
    this.tokenPurchaseSummaryVersion = 0;
    this.tokenBalanceOperation = Promise.resolve();
  }

  get pb() {
    return this.app?.pb || null;
  }

  ticketWithPhotoUrl(record) {
    const ticket = ticketFromRecord(record);
    const photoUrl = (fileName) => {
      if (typeof this.app?.pocketBaseFileUrl === "function") {
        return this.app.pocketBaseFileUrl(POCKETBASE_BOT_TICKETS_COLLECTION, record, fileName);
      }
      return `/pb/api/files/${encodeURIComponent(POCKETBASE_BOT_TICKETS_COLLECTION)}/${encodeURIComponent(record.id)}/${encodeURIComponent(fileName)}`;
    };
    const storedFiles = ticket.photos;
    ticket.progress_updates = ticket.progress_updates.map((update) => ({
      ...update,
      photos: update.photos.map((fileName) => storedPhotoName(fileName, storedFiles)),
    }));
    const progressPhotos = new Set(ticket.progress_updates.flatMap((update) => update.photos));
    ticket.photo_urls = ticket.photos.filter((fileName) => !progressPhotos.has(fileName)).map(photoUrl);
    ticket.photo_url = ticket.photo_urls[0] || "";
    ticket.progress_updates = ticket.progress_updates.map((update) => ({
      ...update,
      photo_urls: update.photos.map(photoUrl),
    }));
    return ticket;
  }

  tokenPurchaseWithPhotoUrl(record) {
    const photoName = Array.isArray(record.photo) ? record.photo[0] : record.photo;
    const photoUrl = photoName
      ? typeof this.app?.pocketBaseFileUrl === "function"
        ? this.app.pocketBaseFileUrl(POCKETBASE_BOT_TOKEN_PURCHASES_COLLECTION, record, photoName)
        : `/pb/api/files/${encodeURIComponent(POCKETBASE_BOT_TOKEN_PURCHASES_COLLECTION)}/${encodeURIComponent(record.id)}/${encodeURIComponent(photoName)}`
      : "";
    return { ...record, photo_url: photoUrl };
  }

  ticketForIncoming(ticket) {
    const completionPhotos = (ticket.progress_updates || [])
      .filter((update) => update.kind === "completion")
      .flatMap((update) => update.photo_urls || []);
    const publicTicket = {
      ...ticket,
      photo_urls: [...new Set([...(ticket.photo_urls || []), ...completionPhotos])],
    };
    publicTicket.photo_url = publicTicket.photo_urls[0] || "";
    delete publicTicket.progress_updates;
    return publicTicket;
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
        this.app.ensurePocketBaseCollection(POCKETBASE_BOT_SCHEDULES_COLLECTION, BOT_SCHEDULE_FIELDS, { listRule: "", viewRule: "" }),
        this.app.ensurePocketBaseCollection(POCKETBASE_BOT_SCHEDULE_RUNS_COLLECTION, BOT_SCHEDULE_RUN_FIELDS, { listRule: "", viewRule: "" }),
        this.app.ensurePocketBaseCollection(POCKETBASE_BOT_TOKEN_PURCHASES_COLLECTION, BOT_TOKEN_PURCHASE_FIELDS, { listRule: "", viewRule: "" }),
        this.app.ensurePocketBaseCollection(POCKETBASE_BOT_TOKEN_BALANCE_COLLECTION, BOT_TOKEN_BALANCE_FIELDS, { listRule: "", viewRule: "" }),
      ]);
      this.available = true;
      this.lastError = "";
      this.startTokenAlertWatcher();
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
    return records.map((record) => this.ticketWithPhotoUrl(record));
  }

  async listTicketPage({ page = 1, query = "", status = "", type = "" } = {}, pageSize = BOT_TICKET_PAGE_SIZE) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk data bot.");
    await this.app.ensurePocketBaseAuth();

    const filter = buildTicketFilter({ query, status, type });
    const collection = this.pb.collection(POCKETBASE_BOT_TICKETS_COLLECTION);
    const pageNumber = Number(page);
    const requestedPage = Number.isFinite(pageNumber) && pageNumber >= 1
      ? Math.min(Math.floor(pageNumber), 1_000_000)
      : 1;
    let result = await collection.getList(requestedPage, pageSize, {
      sort: "-created_at",
      ...(filter ? { filter } : {}),
    });
    const totalPages = Math.max(1, Number(result.totalPages) || 1);
    const actualPage = Math.min(requestedPage, totalPages);
    if (actualPage !== requestedPage) {
      result = await collection.getList(actualPage, pageSize, {
        sort: "-created_at",
        ...(filter ? { filter } : {}),
      });
    }

    return {
      tickets: result.items.map((record) => this.ticketWithPhotoUrl(record)),
      pagination: {
        page: actualPage,
        perPage: pageSize,
        totalPages,
        totalItems: Number(result.totalItems) || 0,
      },
    };
  }

  async listIncomingTickets(filters = {}) {
    const [page, stats] = await Promise.all([
      this.listTicketPage(filters, PUBLIC_TICKET_PAGE_SIZE),
      this.getPublicTicketStats(),
    ]);
    return {
      ...page,
      tickets: page.tickets.map((ticket) => this.ticketForIncoming(ticket)),
      stats,
      updated_at: new Date().toISOString(),
    };
  }

  async getPublicTicketStats() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk data bot.");
    const now = Date.now();
    if (this.publicTicketStatsCache && this.publicTicketStatsCache.expiresAt > now) {
      return this.publicTicketStatsCache.value;
    }
    await this.app.ensurePocketBaseAuth();
    const collection = this.pb.collection(POCKETBASE_BOT_TICKETS_COLLECTION);
    const count = async (filter = "") => {
      const result = await collection.getList(1, 1, { fields: "id", ...(filter ? { filter } : {}) });
      return result.totalItems;
    };
    const [total, baru, dikerjakan, menunggu, selesai, dibatalkan, complain, maintenance, report] = await Promise.all([
      count(),
      count('status = "BARU"'),
      count('(status = "DIKERJAKAN" || status = "DIBERJAKAN")'),
      count('status = "MENUNGGU"'),
      count('status = "SELESAI"'),
      count('status = "DIBATALKAN"'),
      count('type = "COMPLAIN"'),
      count('type = "MAINTENANCE"'),
      count('type = "REPORT"'),
    ]);
    const stats = {
      total,
      open: total - selesai - dibatalkan,
      byStatus: { BARU: baru, DIKERJAKAN: dikerjakan, MENUNGGU: menunggu, SELESAI: selesai, DIBATALKAN: dibatalkan },
      byType: { COMPLAIN: complain, MAINTENANCE: maintenance, REPORT: report },
    };
    this.publicTicketStatsCache = { value: stats, expiresAt: now + BOT_STATS_CACHE_MS };
    return stats;
  }

  async listTicketsForExport({ query = "", status = "", type = "" } = {}) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk data bot.");
    await this.app.ensurePocketBaseAuth();

    const filter = buildTicketFilter({ query, status, type });
    const collection = this.pb.collection(POCKETBASE_BOT_TICKETS_COLLECTION);
    const options = { sort: "-created_at", ...(filter ? { filter } : {}) };
    const records = [];
    let page = 1;
    let totalPages = 1;
    while (page <= totalPages) {
      const result = await collection.getList(page, BOT_TICKET_EXPORT_PAGE_SIZE, options);
      records.push(...result.items);
      totalPages = Math.max(1, Number(result.totalPages) || 1);
      page += 1;
    }
    return records.map((record) => this.ticketWithPhotoUrl(record));
  }

  async listTokenPurchasePage({ page = 1, query = "" } = {}) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk pembelian token.");
    await this.app.ensurePocketBaseAuth();

    const filter = buildTokenPurchaseFilter(query);
    const collection = this.pb.collection(POCKETBASE_BOT_TOKEN_PURCHASES_COLLECTION);
    const pageNumber = Number(page);
    const requestedPage = Number.isFinite(pageNumber) && pageNumber >= 1
      ? Math.min(Math.floor(pageNumber), 1_000_000)
      : 1;
    let result = await collection.getList(requestedPage, BOT_TOKEN_PURCHASE_PAGE_SIZE, {
      sort: "-created_at",
      ...(filter ? { filter } : {}),
    });
    const totalPages = Math.max(1, Number(result.totalPages) || 1);
    const actualPage = Math.min(requestedPage, totalPages);
    if (actualPage !== requestedPage) {
      result = await collection.getList(actualPage, BOT_TOKEN_PURCHASE_PAGE_SIZE, {
        sort: "-created_at",
        ...(filter ? { filter } : {}),
      });
    }

    return {
      purchases: result.items.map((record) => this.tokenPurchaseWithPhotoUrl(record)),
      pagination: {
        page: actualPage,
        perPage: BOT_TOKEN_PURCHASE_PAGE_SIZE,
        totalPages,
        totalItems: Number(result.totalItems) || 0,
      },
    };
  }

  async getTokenPurchaseSummary() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk pembelian token.");
    const now = Date.now();
    if (this.tokenPurchaseSummaryCache && this.tokenPurchaseSummaryCache.expiresAt > now) {
      return this.tokenPurchaseSummaryCache.value;
    }
    const version = this.tokenPurchaseSummaryVersion;
    await this.app.ensurePocketBaseAuth();
    const records = await this.pb
      .collection(POCKETBASE_BOT_TOKEN_PURCHASES_COLLECTION)
      .getFullList({ fields: "amount,created_at" });
    const currentMonth = monthKeyAtTimezone(new Date(), BOT_TIMEZONE);
    const summary = {
      count: records.length,
      totalAmount: 0,
      monthCount: 0,
      monthAmount: 0,
      byMonth: {},
    };
    for (const record of records) {
      const amount = Number(record.amount) || 0;
      summary.totalAmount += amount;
      const month = monthKeyAtTimezone(record.created_at, BOT_TIMEZONE);
      if (month) {
        const monthSummary = summary.byMonth[month] || { count: 0, amount: 0 };
        monthSummary.count += 1;
        monthSummary.amount += amount;
        summary.byMonth[month] = monthSummary;
      }
      if (month === currentMonth) {
        summary.monthCount += 1;
        summary.monthAmount += amount;
      }
    }
    if (version === this.tokenPurchaseSummaryVersion) {
      this.tokenPurchaseSummaryCache = {
        value: summary,
        expiresAt: now + BOT_STATS_CACHE_MS,
      };
    }
    return summary;
  }

  async runTokenBalanceOperation(operation) {
    const previous = this.tokenBalanceOperation;
    let release;
    this.tokenBalanceOperation = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  async saveManualTokenPurchase(input, id = "") {
    return this.runTokenBalanceOperation(() => this.saveManualTokenPurchaseUnlocked(input, id));
  }

  async saveManualTokenPurchaseUnlocked(input, id = "") {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk pembelian token.");
    if (!input || typeof input !== "object" || Array.isArray(input)) throw tokenInputError("Data transaksi tidak valid.");
    if (id && !/^[a-zA-Z0-9]+$/.test(id)) throw tokenInputError("ID transaksi tidak valid.");
    const roomName = typeof input.room_name === "string" ? input.room_name.trim() : "";
    const purpose = typeof input.purpose === "string" ? input.purpose.trim() : "";
    if (!roomName || roomName.length > 100) throw tokenInputError("Nama ruangan wajib diisi, maksimal 100 karakter.");
    if (!purpose || purpose.length > 500) throw tokenInputError("Keperluan wajib diisi, maksimal 500 karakter.");
    const amount = tokenInteger(input.amount, "Nominal", 1);
    const fee = tokenInteger(input.admin_fee, "Biaya admin");
    let createdAt;
    if (input.created_at !== undefined) {
      if (typeof input.created_at !== "string" ||
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(input.created_at)) {
        throw tokenInputError("Waktu transaksi tidak valid.");
      }
      const date = new Date(input.created_at);
      if (!Number.isFinite(date.getTime()) || date.toISOString() !== input.created_at.replace(/Z$/, input.created_at.includes(".") ? "Z" : ".000Z")) {
        throw tokenInputError("Waktu transaksi tidak valid.");
      }
      createdAt = date.toISOString();
    } else if (!id) {
      throw tokenInputError("Waktu transaksi wajib diisi.");
    }
    const photo = input.photo ? await tokenPhoto(input.photo) : null;
    await this.app.ensurePocketBaseAuth();
    const collection = this.pb.collection(POCKETBASE_BOT_TOKEN_PURCHASES_COLLECTION);
    const existing = id ? await collection.getOne(id) : null;
    if (existing) {
      const current = tokenPurchaseSnapshot(existing);
      if (!input.expected || typeof input.expected !== "object" ||
          Object.keys(current).some((key) => input.expected[key] !== current[key])) {
        const error = new Error("Transaksi telah berubah. Muat ulang data sebelum mengedit kembali.");
        error.statusCode = 409;
        throw error;
      }
    }
    const balanceState = await this.readTokenBalanceState();
    const oldAmount = Number(existing?.amount ?? 0);
    const oldFee = Number(existing?.admin_fee ?? 0);
    const difference = amount + fee - oldAmount - oldFee;
    if (!Number.isSafeInteger(amount + fee) || !Number.isSafeInteger(difference) ||
        !Number.isSafeInteger(balanceState.total_spent + difference) ||
        (balanceState.balance !== null && !Number.isSafeInteger(balanceState.balance - difference))) {
      throw tokenInputError("Nominal transaksi melebihi batas perhitungan saldo yang aman.");
    }
    if (balanceState.record_id && !balanceState.adjustment_mode) {
      const migrated = await this.pb.collection(POCKETBASE_BOT_TOKEN_BALANCE_COLLECTION).update(balanceState.record_id, {
        balance: balanceState.balance,
        spent_at_credit: balanceState.total_spent,
        adjustment_mode: true,
      });
      if (migrated.adjustment_mode !== true) {
        throw new Error("Pengaturan koreksi saldo belum tersedia di PocketBase. Periksa inisialisasi koleksi backend.");
      }
    }
    const data = {
      room_name: roomName,
      amount,
      admin_fee: fee,
      purpose,
      ...(!existing || Number(existing.amount) !== amount ? { amount_raw: String(amount) } : {}),
      ...(createdAt ? { created_at: createdAt } : {}),
      ...(!existing ? { sender: "Input manual (admin)", message_id: "" } : {}),
    };
    let payload = data;
    if (photo) {
      payload = new FormData();
      for (const [key, value] of Object.entries(data)) payload.append(key, String(value));
      payload.append("photo", new Blob([photo.bytes], { type: photo.type }), `bukti.${photo.extension}`);
    }
    const record = existing ? await collection.update(id, payload) : await collection.create(payload);
    this.tokenPurchaseSummaryVersion += 1;
    this.tokenPurchaseSummaryCache = null;
    return this.tokenPurchaseWithPhotoUrl(record);
  }

  async listTokenPurchasesForExport({ query = "" } = {}) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk pembelian token.");
    await this.app.ensurePocketBaseAuth();
    const filter = buildTokenPurchaseFilter(query);
    const collection = this.pb.collection(POCKETBASE_BOT_TOKEN_PURCHASES_COLLECTION);
    const options = { sort: "-created_at", ...(filter ? { filter } : {}) };
    const records = [];
    let page = 1;
    let totalPages = 1;
    while (page <= totalPages) {
      const result = await collection.getList(page, BOT_TOKEN_PURCHASE_EXPORT_PAGE_SIZE, options);
      records.push(...result.items);
      totalPages = Math.max(1, Number(result.totalPages) || 1);
      page += 1;
    }
    return records.map((record) => this.tokenPurchaseWithPhotoUrl(record));
  }

  async getTokenPurchaseTotalAmount() {
    const records = await this.pb
      .collection(POCKETBASE_BOT_TOKEN_PURCHASES_COLLECTION)
      .getFullList({ fields: "amount,admin_fee" });
    const total = records.reduce((sum, record) => {
      const amount = Number(record.amount);
      const fee = Number(record.admin_fee) || 0;
      if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isSafeInteger(fee) || fee < 0) {
        throw new Error("Nominal transaksi token tidak valid untuk perhitungan saldo.");
      }
      return sum + amount + fee;
    }, 0);
    if (!Number.isSafeInteger(total)) {
      throw new Error("Total pengeluaran token melebihi batas perhitungan yang aman.");
    }
    return total;
  }

  async readTokenBalanceState() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk balance token.");
    await this.app.ensurePocketBaseAuth();
    const totalSpent = await this.getTokenPurchaseTotalAmount();
    const collection = this.pb.collection(POCKETBASE_BOT_TOKEN_BALANCE_COLLECTION);
    let record;
    try {
      record = await collection.getFirstListItem('key="current"');
    } catch (error) {
      if (isPocketBaseNotFound(error)) {
        return { balance: null, updated_at: "", total_spent: totalSpent, record_id: "" };
      }
      throw error;
    }

    let spentAtCredit = Number(record.spent_at_credit);
    if (record.spent_at_credit === "" || record.spent_at_credit === null ||
      !Number.isSafeInteger(spentAtCredit) || spentAtCredit < 0) {
      spentAtCredit = totalSpent;
      await collection.update(record.id, { spent_at_credit: spentAtCredit });
    }
    const storedBalance = Number(record.balance);
    if (!Number.isSafeInteger(storedBalance)) {
      throw new Error("Saldo awal token tersimpan tidak valid.");
    }
    const difference = totalSpent - spentAtCredit;
    const adjustmentMode = record.adjustment_mode === true;
    const balance = storedBalance - (adjustmentMode ? difference : Math.max(0, difference));
    if (!Number.isSafeInteger(balance)) {
      throw new Error("Saldo token melebihi batas perhitungan yang aman.");
    }
    return {
      balance,
      updated_at: String(record.updated_at || ""),
      total_spent: totalSpent,
      record_id: record.id,
      adjustment_mode: adjustmentMode,
    };
  }

  async getTokenAdminFeeRecord() {
    try {
      return await this.pb.collection(POCKETBASE_BOT_TOKEN_BALANCE_COLLECTION).getFirstListItem('key="admin_fee"');
    } catch (error) {
      if (isPocketBaseNotFound(error)) return null;
      throw error;
    }
  }

  /** Biaya admin per transaksi yang dibebankan aplikasi dompet digital. */
  async getTokenAdminFee() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk balance token.");
    await this.app.ensurePocketBaseAuth();
    const record = await this.getTokenAdminFeeRecord();
    const fee = Number(record?.admin_fee);
    return Number.isSafeInteger(fee) && fee > 0 ? fee : 0;
  }

  async saveTokenAdminFee(value) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk balance token.");
    const raw = typeof value === "string" ? value.trim() : value;
    const fee = typeof raw === "number" || (typeof raw === "string" && /^\d+$/.test(raw)) ? Number(raw) : Number.NaN;
    if (!Number.isSafeInteger(fee) || fee < 0) {
      const error = new Error("Biaya admin harus berupa bilangan rupiah bulat yang tidak negatif.");
      error.statusCode = 400;
      throw error;
    }
    await this.app.ensurePocketBaseAuth();
    const collection = this.pb.collection(POCKETBASE_BOT_TOKEN_BALANCE_COLLECTION);
    const data = { key: "admin_fee", admin_fee: fee, updated_at: new Date().toISOString() };
    const existing = await this.getTokenAdminFeeRecord();
    if (existing) await collection.update(existing.id, data);
    else await collection.create(data);
    return this.getTokenBalance();
  }

  async getTokenAlertRecord() {
    try {
      return await this.pb.collection(POCKETBASE_BOT_TOKEN_BALANCE_COLLECTION).getFirstListItem('key="alert"');
    } catch (error) {
      if (isPocketBaseNotFound(error)) return null;
      throw error;
    }
  }

  async getTokenAlert() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk balance token.");
    await this.app.ensurePocketBaseAuth();
    const record = await this.getTokenAlertRecord();
    let stored = {};
    try {
      stored = record?.alert_config ? JSON.parse(record.alert_config) : {};
    } catch {
      stored = {};
    }
    try {
      return normalizeTokenAlertConfig(stored);
    } catch {
      return normalizeTokenAlertConfig({});
    }
  }

  async writeTokenAlert(config) {
    const collection = this.pb.collection(POCKETBASE_BOT_TOKEN_BALANCE_COLLECTION);
    const data = { key: "alert", alert_config: JSON.stringify(config), updated_at: new Date().toISOString() };
    const existing = await this.getTokenAlertRecord();
    if (existing) await collection.update(existing.id, data);
    else await collection.create(data);
    return config;
  }

  async saveTokenAlert(input = {}) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk balance token.");
    const current = await this.getTokenAlert();
    const next = normalizeTokenAlertConfig({ ...input, notified: current.notified, notified_at: current.notified_at });
    // Perubahan batas membuka kembali notifikasi agar dievaluasi ulang.
    if (next.threshold !== current.threshold || (next.enabled && !current.enabled)) {
      next.notified = false;
      next.notified_at = "";
    }
    await this.writeTokenAlert(next);
    this.checkTokenAlert().catch((error) => console.warn("[bot] cek notifikasi saldo gagal:", error.message));
    return next;
  }

  async listWhatsAppContacts() {
    const result = await this.botService("/bot/contacts");
    if (!result.ok) throw new Error(result.error || "Daftar kontak WhatsApp tidak tersedia.");
    if (!Array.isArray(result.contacts)) throw new Error("Respons daftar kontak WhatsApp tidak valid.");
    return result.contacts;
  }

  async saveAllowedTokenSenders(ids) {
    if (!Array.isArray(ids) || ids.length > 500 || ids.some((id) => typeof id !== "string" || !/^\d+@c\.us$/.test(id))) {
      const error = new Error("Daftar kontak admin token tidak valid.");
      error.statusCode = 400;
      throw error;
    }
    const allowedTokenSenderIds = [...new Set(ids)];
    let contacts;
    try {
      contacts = await this.listWhatsAppContacts();
    } catch (error) {
      error.statusCode = 503;
      throw error;
    }
    const current = await this.getSettings();
    const availableIds = new Set([
      ...contacts.map((contact) => contact.id),
      ...(Array.isArray(current.allowedTokenSenderIds) ? current.allowedTokenSenderIds : []),
    ]);
    if (allowedTokenSenderIds.some((id) => !availableIds.has(id))) {
      const error = new Error("Kontak tidak ditemukan pada sesi WhatsApp. Muat ulang daftar kontak.");
      error.statusCode = 400;
      throw error;
    }
    return this.saveSettings({ allowedTokenSenderIds });
  }

  async buildTokenReportXlsx(balance) {
    const purchases = await this.listTokenPurchasesForExport();
    const stamp = (value) => {
      const date = new Date(value || "");
      return Number.isNaN(date.getTime())
        ? String(value || "")
        : date.toLocaleString("id-ID", { timeZone: BOT_TIMEZONE });
    };
    const rows = [["Tanggal", "Ruangan", "Nominal (Rp)", "Biaya admin (Rp)", "Total terpotong (Rp)", "Keperluan", "Foto bukti", "Pengirim", "No. HP", "Grup"]];
    const images = [];
    for (const purchase of purchases) {
      const amount = Number(purchase.amount) || 0;
      const fee = Number(purchase.admin_fee) || 0;
      rows.push([
        stamp(purchase.created_at), purchase.room_name || "", amount, fee, amount + fee,
        purchase.purpose || "", purchase.photo_url ? "" : "-", purchase.sender || "",
        purchase.sender_phone || "", purchase.group_name || "",
      ]);
      if (purchase.photo_url) {
        const photo = await this.readTokenPurchasePhoto(purchase);
        const { data, info } = await sharp(photo.bytes)
          .rotate()
          .resize({ width: 1200, height: 900, fit: "inside", withoutEnlargement: true })
          .flatten({ background: "#ffffff" })
          .jpeg({ quality: 82 })
          .toBuffer({ resolveWithObject: true });
        const scale = Math.min(1, 150 / info.width, 100 / info.height);
        images.push({
          bytes: data, row: rows.length, column: 6,
          widthPx: Math.max(1, Math.round(info.width * scale)),
          heightPx: Math.max(1, Math.round(info.height * scale)),
          description: `Bukti ${purchase.room_name || purchase.id}`,
        });
      }
    }
    rows.push([], ["Sisa saldo", "", Number(balance) || 0]);
    const blob = makeXlsxBlob(rows, [24, 24, 18, 18, 22, 48, 24, 24, 20, 32], { sheetName: "Pembelian Token", images });
    return Buffer.from(await blob.arrayBuffer());
  }

  async readTokenPurchasePhoto(record) {
    const fileName = Array.isArray(record.photo) ? record.photo[0] : record.photo;
    if (!fileName) throw new Error("Foto bukti pembelian token tidak tersedia.");
    await this.app.ensurePocketBaseAuth();
    const fileUrl = this.pb.files.getURL(record, fileName);
    const token = this.pb.authStore?.token;
    const response = await fetch(fileUrl, { headers: token ? { Authorization: token } : {} });
    if (!response.ok) throw new Error(`Gagal membaca foto bukti token dari PocketBase (HTTP ${response.status}).`);
    const contentType = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase().replace(/^image\/jpg$/, "image/jpeg");
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(contentType)) {
      throw new Error("Foto bukti token bukan berkas gambar yang didukung.");
    }
    return { bytes: Buffer.from(await response.arrayBuffer()), contentType };
  }

  async getTokenPurchasePhoto(id) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk pembelian token.");
    await this.app.ensurePocketBaseAuth();
    let record;
    try {
      record = await this.pb.collection(POCKETBASE_BOT_TOKEN_PURCHASES_COLLECTION).getOne(id);
    } catch (error) {
      if (isPocketBaseNotFound(error)) return null;
      throw error;
    }
    if (!record.photo || (Array.isArray(record.photo) && !record.photo.length)) return null;
    return this.readTokenPurchasePhoto(record);
  }

  async checkTokenAlert() {
    if (!this.pb || this.tokenAlertRunning) return { sent: 0 };
    this.tokenAlertRunning = true;
    try {
      const config = await this.getTokenAlert();
      if (!config.enabled) return { sent: 0 };
      const { balance } = await this.getTokenBalance();
      if (!Number.isSafeInteger(balance)) return { sent: 0 };
      if (balance > config.threshold) {
        if (config.notified) await this.writeTokenAlert({ ...config, notified: false, notified_at: "" });
        return { sent: 0 };
      }
      if (config.notified || !config.recipients.length) return { sent: 0 };

      const formatRp = (value) => `Rp${new Intl.NumberFormat("id-ID").format(value)}`;
      const report = await this.buildTokenReportXlsx(balance);
      const filename = `rekap-token-${new Date().toISOString().slice(0, 10)}.xlsx`;
      const caption = [
        "⚠️ *Saldo token listrik menipis*",
        `Sisa saldo: *${formatRp(balance)}*`,
        `Batas notifikasi: ${formatRp(config.threshold)}`,
        "Rekap pembelian token terlampir.",
      ].join("\n");
      let sent = 0;
      for (const recipient of config.recipients) {
        const result = await this.botService("/bot/send-document", {
          method: "POST",
          body: JSON.stringify({
            chatId: recipient.id,
            filename,
            mimetype: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            base64: report.toString("base64"),
            caption,
          }),
        });
        if (result.ok) sent += 1;
        else console.warn(`[bot] notifikasi saldo ke ${recipient.id} gagal: ${result.error}`);
      }
      if (sent > 0) {
        await this.writeTokenAlert({ ...config, notified: true, notified_at: new Date().toISOString() });
      }
      return { sent };
    } finally {
      this.tokenAlertRunning = false;
    }
  }

  startTokenAlertWatcher() {
    if (this.tokenAlertTimer) return;
    this.tokenAlertTimer = setInterval(() => {
      this.checkTokenAlert().catch((error) => console.warn("[bot] cek notifikasi saldo gagal:", error.message));
    }, TOKEN_ALERT_INTERVAL_MS);
    this.tokenAlertTimer.unref?.();
  }

  async getTokenBalance() {
    return this.runTokenBalanceOperation(() => this.getTokenBalanceUnlocked());
  }

  async getTokenBalanceUnlocked() {
    const { balance, updated_at } = await this.readTokenBalanceState();
    return {
      balance,
      updated_at,
      admin_fee: await this.getTokenAdminFee(),
      low_balance_threshold: BOT_TOKEN_BALANCE_LOW_THRESHOLD,
    };
  }

  async saveTokenBalance(value) {
    return this.runTokenBalanceOperation(() => this.saveTokenBalanceUnlocked(value));
  }

  async saveTokenBalanceUnlocked(value) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk balance token.");
    const rawBalance = typeof value === "string" ? value.trim() : value;
    const isNumericInput = typeof rawBalance === "number" ||
      (typeof rawBalance === "string" && /^\d+$/.test(rawBalance));
    const balance = isNumericInput ? Number(rawBalance) : Number.NaN;
    if (!Number.isSafeInteger(balance) || balance < 0) {
      const error = new Error("Saldo awal harus berupa bilangan rupiah bulat yang tidak negatif.");
      error.statusCode = 400;
      throw error;
    }

    await this.app.ensurePocketBaseAuth();
    const totalSpent = await this.getTokenPurchaseTotalAmount();
    const collection = this.pb.collection(POCKETBASE_BOT_TOKEN_BALANCE_COLLECTION);
    const data = {
      key: "current",
      balance,
      spent_at_credit: totalSpent,
      updated_at: new Date().toISOString(),
    };
    let existing = null;
    try {
      existing = await collection.getFirstListItem('key="current"');
    } catch (error) {
      if (!isPocketBaseNotFound(error)) throw error;
    }
    if (existing) await collection.update(existing.id, data);
    else await collection.create(data);
    return {
      balance,
      updated_at: data.updated_at,
      admin_fee: await this.getTokenAdminFee(),
      low_balance_threshold: BOT_TOKEN_BALANCE_LOW_THRESHOLD,
    };
  }

  async topUpTokenBalance(value) {
    return this.runTokenBalanceOperation(() => this.topUpTokenBalanceUnlocked(value));
  }

  async topUpTokenBalanceUnlocked(value) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk balance token.");
    const rawAmount = typeof value === "string" ? value.trim() : value;
    const isNumericInput = typeof rawAmount === "number" ||
      (typeof rawAmount === "string" && /^\d+$/.test(rawAmount));
    const amount = isNumericInput ? Number(rawAmount) : Number.NaN;
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      const error = new Error("Nominal top up harus berupa bilangan rupiah bulat lebih dari nol.");
      error.statusCode = 400;
      throw error;
    }

    const current = await this.readTokenBalanceState();
    if (current.balance === null) {
      const error = new Error("Masukkan saldo awal token terlebih dahulu.");
      error.statusCode = 400;
      throw error;
    }
    const balance = current.balance + amount;
    if (!Number.isSafeInteger(balance)) {
      const error = new Error("Saldo hasil top up melebihi batas perhitungan yang aman.");
      error.statusCode = 400;
      throw error;
    }
    const updatedAt = new Date().toISOString();
    await this.pb.collection(POCKETBASE_BOT_TOKEN_BALANCE_COLLECTION).update(
      current.record_id,
      {
        balance,
        spent_at_credit: current.total_spent,
        updated_at: updatedAt,
      },
    );
    return {
      balance,
      updated_at: updatedAt,
      admin_fee: await this.getTokenAdminFee(),
      low_balance_threshold: BOT_TOKEN_BALANCE_LOW_THRESHOLD,
    };
  }

  async getTicketPhoto(ticketId, requestedUrl) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk data bot.");
    await this.app.ensurePocketBaseAuth();

    let record;
    try {
      record = await this.pb
        .collection(POCKETBASE_BOT_TICKETS_COLLECTION)
        .getFirstListItem(`ticket_id="${escapeFilter(ticketId)}"`);
    } catch (error) {
      if (isPocketBaseNotFound(error)) return null;
      throw error;
    }

    const ticket = this.ticketWithPhotoUrl(record);
    const progressPhotos = new Set(ticket.progress_updates.flatMap((update) => update.photos));
    const initialPhotos = ticket.photos.filter((fileName) => !progressPhotos.has(fileName));
    const allowedPhotos = [
      ...initialPhotos.map((fileName, index) => ({ fileName, url: ticket.photo_urls[index] })),
      ...ticket.progress_updates.flatMap((update) =>
        update.photos.map((fileName, index) => ({ fileName, url: update.photo_urls[index] })),
      ),
    ];
    const selectedPhoto = allowedPhotos.find((photo) => photo.url === requestedUrl);
    if (!selectedPhoto) return null;

    const fileUrl = this.pb.files.getURL(record, selectedPhoto.fileName);
    const token = this.pb.authStore?.token;
    const response = await fetch(fileUrl, {
      headers: token ? { Authorization: token } : {},
    });
    if (!response.ok) {
      throw new Error(`Gagal membaca foto ticket dari PocketBase (HTTP ${response.status}).`);
    }

    const rawContentType = String(response.headers.get("content-type") || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    const contentType = rawContentType === "image/jpg" ? "image/jpeg" : rawContentType;
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(contentType)) {
      throw new Error("Dokumentasi ticket bukan berkas gambar yang didukung.");
    }
    return {
      bytes: Buffer.from(await response.arrayBuffer()),
      contentType,
    };
  }

  async getStats() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk data bot.");
    const now = Date.now();
    if (this.statsCache && this.statsCache.expiresAt > now) return this.statsCache.value;

    await this.app.ensurePocketBaseAuth();
    const records = await this.pb.collection(POCKETBASE_BOT_TICKETS_COLLECTION).getFullList({
      sort: "-created_at",
      fields: "status,type,priority,pic,created_at,closed_at",
    });
    const stats = computeBotStats(records);
    this.statsCache = { value: stats, expiresAt: now + BOT_STATS_CACHE_MS };
    return stats;
  }

  async findTicket(ticketId) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk data bot.");
    try {
      await this.app.ensurePocketBaseAuth();
      const record = await this.pb
        .collection(POCKETBASE_BOT_TICKETS_COLLECTION)
        .getFirstListItem(`ticket_id="${escapeFilter(ticketId)}"`);
      return this.ticketWithPhotoUrl(record);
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
    return this.ticketWithPhotoUrl(record);
  }

  async updateTicketFromDashboard(input, author) {
    const result = await this.botService("/bot/tickets/dashboard-update", {
      method: "POST",
      body: JSON.stringify({ ...input, author: String(author || "admin").slice(0, 80) }),
    });
    if (!result.ok) {
      const error = new Error(result.error || "Perubahan ticket gagal disimpan.");
      error.statusCode = result.offline ? 503 : (result.status || 500);
      throw error;
    }
    this.statsCache = null;
    this.publicTicketStatsCache = null;
    return result;
  }

  /** Ubah status ticket dari dashboard (dengan validasi transisi). */
  async changeTicketStatus(ticketId, newStatus, note = "", updatedBy = "admin") {
    const ticket = await this.findTicket(ticketId);
    if (!ticket) return { ok: false, error: "ticket_not_found" };

    const current = normalizeBotStatus(ticket.status);
    const target = normalizeBotStatus(newStatus);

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
    this.statsCache = null;
    this.publicTicketStatsCache = null;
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
    this.statsCache = null;
    this.publicTicketStatsCache = null;
    return { ok: true, ticket: updated };
  }

  async deleteTicket(ticketId) {
    if (!this.pb) return false;
    const existing = await this.findTicket(ticketId);
    if (!existing) return false;
    await this.app.ensurePocketBaseAuth();
    await this.pb.collection(POCKETBASE_BOT_TICKETS_COLLECTION).delete(existing.id);
    this.statsCache = null;
    this.publicTicketStatsCache = null;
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

  async listSchedules() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk jadwal bot.");
    await this.app.ensurePocketBaseAuth();
    const records = await this.pb.collection(POCKETBASE_BOT_SCHEDULES_COLLECTION)
      .getFullList({ sort: "next_run_at" });
    return records.map((record) => ({
      ...record,
      weekdays: record.weekdays ? JSON.parse(record.weekdays) : [],
      active: Boolean(record.active),
    }));
  }

  async listScheduleRuns(limit = 500) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk riwayat jadwal bot.");
    await this.app.ensurePocketBaseAuth();
    const result = await this.pb.collection(POCKETBASE_BOT_SCHEDULE_RUNS_COLLECTION)
      .getList(1, Math.min(Number(limit) || 500, 500), { sort: "-scheduled_for" });
    return result.items;
  }

  async listWhatsAppGroups() {
    const result = await this.botService("/bot/groups");
    if (!result.ok) throw new Error(result.error || "Daftar grup WhatsApp tidak tersedia.");
    if (!Array.isArray(result.groups)) throw new Error("Respons daftar grup WhatsApp tidak valid.");
    return result.groups;
  }

  async discoverGoogleNestDevices() {
    const result = await this.botService("/bot/google-nest/devices");
    if (!result.ok) return result;
    if (!Array.isArray(result.devices)) {
      return { ok: false, error: "Respons scanner Google Nest tidak valid." };
    }
    return { ok: true, devices: result.devices };
  }

  async groupAccess() {
    const [groups, settings] = await Promise.all([
      this.listWhatsAppGroups(),
      this.getSettings(),
    ]);
    const allowedGroupIds = Array.isArray(settings.allowedGroupIds)
      ? [...new Set(settings.allowedGroupIds.map((id) => String(id || "").trim()).filter((id) => id.endsWith("@g.us")))]
      : [];
    const allowedIds = new Set(allowedGroupIds);
    return {
      groups: groups.map((group) => ({ ...group, allowed: allowedIds.has(group.id) })),
      allowed_group_ids: allowedGroupIds,
    };
  }

  async saveAllowedGroups(groupIds) {
    if (!Array.isArray(groupIds) || groupIds.length > 500) {
      const error = new Error("Daftar grup yang diizinkan tidak valid.");
      error.statusCode = 400;
      throw error;
    }
    const allowedGroupIds = [...new Set(groupIds.map((id) => String(id || "").trim()))];
    if (allowedGroupIds.some((id) => !id.endsWith("@g.us"))) {
      const error = new Error("Setiap pilihan harus berupa ID grup WhatsApp yang valid.");
      error.statusCode = 400;
      throw error;
    }

    let groups;
    try {
      groups = await this.listWhatsAppGroups();
    } catch (error) {
      error.statusCode = 503;
      throw error;
    }
    const availableIds = new Set(groups.map((group) => group.id));
    if (allowedGroupIds.some((id) => !availableIds.has(id))) {
      const error = new Error("Satu atau beberapa grup tidak ditemukan pada sesi WhatsApp aktif. Muat ulang daftar grup.");
      error.statusCode = 400;
      throw error;
    }

    const settings = await this.saveSettings({ allowedGroupIds });
    const allowedIds = new Set(allowedGroupIds);
    return {
      groups: groups.map((group) => ({ ...group, allowed: allowedIds.has(group.id) })),
      allowed_group_ids: Array.isArray(settings.allowedGroupIds) ? settings.allowedGroupIds : allowedGroupIds,
    };
  }

  async listAllowedWhatsAppGroups() {
    const [groups, settings] = await Promise.all([
      this.listWhatsAppGroups(),
      this.getSettings(),
    ]);
    const allowedIds = new Set(
      Array.isArray(settings.allowedGroupIds)
        ? settings.allowedGroupIds.map((id) => String(id || "").trim())
        : [],
    );
    return groups.filter((group) => allowedIds.has(group.id));
  }

  async saveChecklistReminderGroups(groupIds) {
    if (!Array.isArray(groupIds) || groupIds.length > 500 ||
        groupIds.some((id) => typeof id !== "string" || !id.endsWith("@g.us"))) {
      const error = new Error("Daftar grup pengingat checklist tidak valid.");
      error.statusCode = 400;
      throw error;
    }
    const settings = await this.getSettings();
    const allowed = new Set(Array.isArray(settings.allowedGroupIds) ? settings.allowedGroupIds : []);
    const checklistReminderGroupIds = [...new Set(groupIds)];
    if (checklistReminderGroupIds.some((id) => !allowed.has(id))) {
      const error = new Error("Grup pengingat checklist harus termasuk grup yang diizinkan.");
      error.statusCode = 400;
      throw error;
    }
    return this.saveSettings({ checklistReminderGroupIds });
  }

  async createSchedule(input, createdBy) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk jadwal bot.");
    await this.app.ensurePocketBaseAuth();
    let schedule;
    try {
      schedule = normalizeScheduleInput(input, { timezone: BOT_TIMEZONE });
    } catch (error) {
      error.statusCode = 400;
      throw error;
    }
    let groups;
    try {
      groups = await this.listAllowedWhatsAppGroups();
    } catch (error) {
      error.statusCode = 503;
      throw error;
    }
    const selectedGroup = groups.find((group) => group.id === schedule.group_id);
    if (!selectedGroup) {
      const error = new Error("Grup WhatsApp tujuan belum diizinkan atau tidak ditemukan pada sesi bot aktif.");
      error.statusCode = 400;
      throw error;
    }
    const timestamp = new Date().toISOString();
    const record = await this.pb.collection(POCKETBASE_BOT_SCHEDULES_COLLECTION).create({
      ...schedule,
      weekdays: JSON.stringify(schedule.weekdays),
      group_name: selectedGroup.name,
      active: true,
      last_run_at: "",
      last_ticket_id: "",
      created_by: String(createdBy || "admin").slice(0, 120),
      created_at: timestamp,
      updated_at: timestamp,
    });
    this.statsCache = null;
    this.publicTicketStatsCache = null;
    return {
      ...record,
      weekdays: schedule.weekdays,
      active: Boolean(record.active),
    };
  }

  async setScheduleActive(scheduleId, active) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk jadwal bot.");
    if (typeof active !== "boolean") throw new Error("Status jadwal harus berupa boolean.");
    await this.app.ensurePocketBaseAuth();
    const record = await this.pb.collection(POCKETBASE_BOT_SCHEDULES_COLLECTION).update(scheduleId, {
      active,
      updated_at: new Date().toISOString(),
    });
    return {
      ...record,
      weekdays: record.weekdays ? JSON.parse(record.weekdays) : [],
      active: Boolean(record.active),
    };
  }

  async deleteSchedule(scheduleId) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk jadwal bot.");
    await this.app.ensurePocketBaseAuth();
    const pendingRuns = await this.pb.collection(POCKETBASE_BOT_SCHEDULE_RUNS_COLLECTION)
      .getFullList({
        filter: `schedule_id = "${escapeFilter(scheduleId)}" && ticket_id = ""`,
      });
    const updatedAt = new Date().toISOString();
    await Promise.all(pendingRuns.map((run) =>
      this.pb.collection(POCKETBASE_BOT_SCHEDULE_RUNS_COLLECTION).update(run.id, {
        status: "CANCELLED",
        reminder_status: "CANCELLED",
        last_error: "Jadwal dihapus sebelum ticket dibuat.",
        updated_at: updatedAt,
      }),
    ));
    await this.pb.collection(POCKETBASE_BOT_SCHEDULES_COLLECTION).delete(scheduleId);
    return true;
  }

  async scheduleReport(limit = 100) {
    const [schedules, runs] = await Promise.all([
      this.listSchedules(),
      this.listScheduleRuns(limit),
    ]);
    return { schedules, runs };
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
    return {
      ...settings,
      googleNestIp: settings.googleNestIp ?? String(process.env.GOOGLE_NEST_IP || "").trim(),
    };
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

  async streamEvents(res) {
    const controller = new AbortController();
    const headers = {};
    if (BOT_SERVICE_TOKEN) headers["x-bot-token"] = BOT_SERVICE_TOKEN;
    let keepAlive = null;

    try {
      const response = await fetch(`${BOT_SERVICE_URL}/bot/events`, {
        headers,
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const detail = await response.text();
        throw new Error(detail || `HTTP ${response.status}`);
      }

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders?.();
      res.once("close", () => controller.abort());
      keepAlive = setInterval(() => {
        if (!res.destroyed) res.write(": keep-alive\n\n");
      }, 15000);
      keepAlive.unref?.();

      const reader = response.body.getReader();
      try {
        while (!controller.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.destroyed) res.write(Buffer.from(value));
        }
      } finally {
        reader.releaseLock();
        if (!res.destroyed) res.end();
      }
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(502, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify({ error: `Stream status bot gagal: ${error.message}` }));
      } else if (!res.destroyed) {
        res.end();
      }
      if (!controller.signal.aborted) console.warn("[bot] stream status gagal:", error.message);
    } finally {
      if (keepAlive) clearInterval(keepAlive);
      controller.abort();
    }
  }

  async control(action, payload = {}) {
    const allowed = ["start", "stop", "restart", "logout", "reset"];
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
