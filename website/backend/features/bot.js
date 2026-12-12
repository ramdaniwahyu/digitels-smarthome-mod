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
  ["schedule_run_id", "text"],
  {
    name: "photo",
    type: "file",
    maxSelect: 1,
    maxSize: 8 * 1024 * 1024,
    mimeTypes: ["image/jpeg", "image/png", "image/webp", "image/gif"],
    protected: false,
  },
  {
    name: "photos",
    type: "file",
    maxSelect: MAX_TICKET_PHOTOS,
    maxSize: 8 * 1024 * 1024,
    mimeTypes: ["image/jpeg", "image/png", "image/webp", "image/gif"],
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
  ["last_error", "text"],
  ["created_at", "text"],
  ["updated_at", "text"],
];

const BOT_TOKEN_PURCHASE_FIELDS = [
  ["room_name", "text"],
  ["amount", "number"],
  ["amount_raw", "text"],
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
  ["updated_at", "text"],
];

export const BOT_STATUSES = ["BARU", "DIKERJAKAN", "MENUNGGU", "SELESAI", "DIBATALKAN"];

export const BOT_TYPES = ["COMPLAIN", "MAINTENANCE", "REPORT"];
export const BOT_TICKET_PAGE_SIZE = 10;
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
    filterParts.push(`status = "${escapeFilter(normalizedStatus)}"`);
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
    this.tokenPurchaseSummaryCache = null;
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

  async listTicketPage({ page = 1, query = "", status = "", type = "" } = {}) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk data bot.");
    await this.app.ensurePocketBaseAuth();

    const filter = buildTicketFilter({ query, status, type });
    const collection = this.pb.collection(POCKETBASE_BOT_TICKETS_COLLECTION);
    const pageNumber = Number(page);
    const requestedPage = Number.isFinite(pageNumber) && pageNumber >= 1
      ? Math.min(Math.floor(pageNumber), 1_000_000)
      : 1;
    let result = await collection.getList(requestedPage, BOT_TICKET_PAGE_SIZE, {
      sort: "-created_at",
      ...(filter ? { filter } : {}),
    });
    const totalPages = Math.max(1, Number(result.totalPages) || 1);
    const actualPage = Math.min(requestedPage, totalPages);
    if (actualPage !== requestedPage) {
      result = await collection.getList(actualPage, BOT_TICKET_PAGE_SIZE, {
        sort: "-created_at",
        ...(filter ? { filter } : {}),
      });
    }

    return {
      tickets: result.items.map((record) => this.ticketWithPhotoUrl(record)),
      pagination: {
        page: actualPage,
        perPage: BOT_TICKET_PAGE_SIZE,
        totalPages,
        totalItems: Number(result.totalItems) || 0,
      },
    };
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
    this.tokenPurchaseSummaryCache = {
      value: summary,
      expiresAt: now + BOT_STATS_CACHE_MS,
    };
    return summary;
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
      .getFullList({ fields: "amount" });
    const total = records.reduce((sum, record) => {
      const amount = Number(record.amount);
      if (!Number.isSafeInteger(amount) || amount < 0) {
        throw new Error("Nominal transaksi token tidak valid untuk perhitungan saldo.");
      }
      return sum + amount;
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
    const balance = storedBalance - Math.max(0, totalSpent - spentAtCredit);
    if (!Number.isSafeInteger(balance)) {
      throw new Error("Saldo token melebihi batas perhitungan yang aman.");
    }
    return {
      balance,
      updated_at: String(record.updated_at || ""),
      total_spent: totalSpent,
      record_id: record.id,
    };
  }

  async getTokenBalance() {
    const { balance, updated_at } = await this.readTokenBalanceState();
    return {
      balance,
      updated_at,
      low_balance_threshold: BOT_TOKEN_BALANCE_LOW_THRESHOLD,
    };
  }

  async saveTokenBalance(value) {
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
      low_balance_threshold: BOT_TOKEN_BALANCE_LOW_THRESHOLD,
    };
  }

  async topUpTokenBalance(value) {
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
    return { ok: true, ticket: updated };
  }

  async deleteTicket(ticketId) {
    if (!this.pb) return false;
    const existing = await this.findTicket(ticketId);
    if (!existing) return false;
    await this.app.ensurePocketBaseAuth();
    await this.pb.collection(POCKETBASE_BOT_TICKETS_COLLECTION).delete(existing.id);
    this.statsCache = null;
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
