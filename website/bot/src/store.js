import { File } from "node:buffer";
import { randomUUID } from "node:crypto";
import PocketBase from "pocketbase";
import { BOT_CONFIG, monthYearKey, normalizeStatus, nowLocal } from "./commands.js";
import config from "./config.js";

const TICKET_FILE_MAX_BYTES = 30 * 1024 * 1024;
const TICKET_FILE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4"];

const TICKET_FIELDS = [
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
    maxSize: TICKET_FILE_MAX_BYTES,
    mimeTypes: TICKET_FILE_MIME_TYPES,
    protected: false,
  },
  {
    name: "photos",
    type: "file",
    maxSelect: BOT_CONFIG.MAX_TICKET_PHOTOS,
    maxSize: TICKET_FILE_MAX_BYTES,
    mimeTypes: TICKET_FILE_MIME_TYPES,
    protected: false,
  },
];

const TOKEN_PURCHASE_FIELDS = [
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
const TOKEN_PURCHASE_INDEXES = [
  "CREATE UNIQUE INDEX idx_bot_token_purchases_message_id ON bot_token_purchases (message_id) WHERE message_id != ''",
];

const MATERIAL_FIELDS = [
  ["item_id", "text"],
  ["name", "text"],
  ["stock_in", "number"],
  ["used", "number"],
  ["stock", "number"],
  ["updated_at", "text"],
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

const SCHEDULE_FIELDS = [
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

const SCHEDULE_RUN_FIELDS = [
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

const SCHEDULE_RUN_INDEXES = [
  "CREATE UNIQUE INDEX `idx_bot_schedule_runs_run_key` ON `bot_schedule_runs` (`run_key`)",
];

function pbField(field) {
  if (!Array.isArray(field)) {
    return {
      required: false,
      hidden: false,
      presentable: false,
      ...field,
    };
  }
  const [name, type] = field;
  return { name, type, required: false, hidden: false, presentable: false };
}

function ticketPhotoFile(ticketId, photo) {
  if (!(photo?.data instanceof Uint8Array)) {
    throw new Error("Data foto ticket tidak valid.");
  }
  const extensionByMimeType = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "video/mp4": "mp4",
  };
  const extension = extensionByMimeType[photo.mimeType];
  if (!extension) throw new Error("Format foto ticket tidak didukung.");
  return new File([photo.data], `${ticketId}-${randomUUID()}.${extension}`, { type: photo.mimeType });
}

function fileNames(value) {
  const values = Array.isArray(value) ? value : [value];
  return [...new Set(values.filter((name) => typeof name === "string" && name.trim()).map((name) => name.trim()))];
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
    author_phone: String(item?.author_phone || ""),
    group_id: String(item?.group_id || ""),
    created_at: String(item?.created_at || ""),
    created_record_at: String(item?.created_record_at || ""),
    message_id: String(item?.message_id || ""),
    photos: fileNames(item?.photos),
  }));
}

function collectionBody(name, fields, indexes = []) {
  return {
    name,
    type: "base",
    system: false,
    fields: fields.map(pbField),
    indexes,
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
  };
}

function isPocketBaseNotFound(error) {
  return error?.status === 404 || error?.response?.code === 404;
}

function ticketFromRecord(record) {
  const photos = fileNames([...(Array.isArray(record.photos) ? record.photos : [record.photos]), record.photo]);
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
    group_name: record.group_name || "",
    pic: record.pic || "",
    created_at: record.created_at || "",
    created_record_at: record.created || "",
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

async function persistStoredProgressPhotoNames(collection, ticket, record, updates, updateId, expectedPhotoCount) {
  const existingPhotos = new Set(ticket.photos);
  const addedPhotos = ticketFromRecord(record).photos.filter((name) => !existingPhotos.has(name));
  if (addedPhotos.length !== expectedPhotoCount) {
    throw new Error(`PocketBase mengembalikan ${addedPhotos.length} dari ${expectedPhotoCount} foto progress yang diunggah.`);
  }

  const targetUpdate = updates.find((update) => update.id === updateId);
  if (!targetUpdate) throw new Error("Metadata update ticket tidak ditemukan setelah mengunggah foto.");
  const previousPhotoCount = targetUpdate.photos.length - expectedPhotoCount;
  if (previousPhotoCount < 0) throw new Error("Metadata foto update ticket tidak lengkap.");
  const correctedPhotoNames = [...targetUpdate.photos.slice(0, previousPhotoCount), ...addedPhotos];
  if (targetUpdate.photos.every((name, index) => name === correctedPhotoNames[index])) {
    return record;
  }

  const correctedUpdates = updates.map((update) =>
    update.id === updateId ? { ...update, photos: correctedPhotoNames } : update,
  );
  return collection.update(ticket.id, { progress_updates: JSON.stringify(correctedUpdates) });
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
    this.reauthenticating = false;
    this.installAuthRetry();
    this.ticketsCollection = config.ticketsCollection;
    this.logsCollection = config.logsCollection;
    this.settingsCollection = config.settingsCollection;
    this.schedulesCollection = "bot_schedules";
    this.scheduleRunsCollection = "bot_schedule_runs";
    this.tokenPurchasesCollection = "bot_token_purchases";
    this.roomsCollection = config.roomsCollection;
    this.materialsCollection = "materials";
    this.ready = false;
  }

  get available() {
    return Boolean(this.pb);
  }

  // Sesi PocketBase bisa tidak valid di server walau token belum kedaluwarsa; login ulang lalu ulangi sekali.
  installAuthRetry() {
    if (!this.pb) return;
    const originalSend = this.pb.send.bind(this.pb);
    this.pb.send = async (path, options) => {
      try {
        return await originalSend(path, options);
      } catch (error) {
        if (error?.status !== 401 || this.reauthenticating || String(path).includes("auth-with-password")) throw error;
        this.reauthenticating = true;
        try {
          this.pb.authStore.clear();
          if (!(await this.ensureAuth())) throw error;
        } finally {
          this.reauthenticating = false;
        }
        return originalSend(path, options);
      }
    };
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

  async ensureCollection(name, fields, indexes = []) {
    let collection;
    try {
      collection = await this.pb.collections.getOne(name);
    } catch (error) {
      if (!isPocketBaseNotFound(error)) throw error;
    }
    if (!collection) {
      const created = await this.pb.collections.create(collectionBody(name, fields, indexes));
      console.log(`[bot] collection dibuat: ${name}`);
      return created;
    }

    const current = collection.fields || collection.schema || [];
    const names = new Set(current.map((f) => f.name));
    const missing = fields.map(pbField).filter((f) => !names.has(f.name));
    const wantedFiles = new Map(fields.filter((f) => !Array.isArray(f) && f.type === "file").map((f) => [f.name, f]));
    const sourceMessage = fields.find((f) => !Array.isArray(f) && f.name === "source_message" && f.type === "text");
    let filesChanged = false;
    let sourceMessageChanged = false;
    const updatedCurrent = current.map((f) => {
      if (sourceMessage && f.name === sourceMessage.name && f.type === "text" && f.max !== sourceMessage.max) {
        sourceMessageChanged = true;
        return { ...f, max: sourceMessage.max };
      }
      const wanted = wantedFiles.get(f.name);
      if (!wanted || f.type !== "file") return f;
      const same = f.maxSize === wanted.maxSize
        && JSON.stringify(f.mimeTypes || []) === JSON.stringify(wanted.mimeTypes || []);
      if (same) return f;
      filesChanged = true;
      return { ...f, maxSize: wanted.maxSize, mimeTypes: wanted.mimeTypes };
    });
    const currentIndexes = collection.indexes || [];
    const missingIndexes = indexes.filter((index) => !currentIndexes.includes(index));
    if (missing.length || missingIndexes.length || filesChanged || sourceMessageChanged) {
      await this.pb.collections.update(collection.id, {
        ...(missing.length || filesChanged || sourceMessageChanged ? { fields: [...updatedCurrent, ...missing] } : {}),
        ...(missingIndexes.length ? { indexes: [...currentIndexes, ...missingIndexes] } : {}),
      });
      if (missing.length) {
        console.log(`[bot] field baru ditambahkan ke ${name}:`, missing.map((f) => f.name).join(", "));
      }
      if (missingIndexes.length) console.log(`[bot] index baru ditambahkan ke ${name}`);
    }
    return collection;
  }

  async ensureCollections() {
    if (!this.pb) return;
    await Promise.all([
      this.ensureCollection(this.ticketsCollection, TICKET_FIELDS),
      this.ensureCollection(this.logsCollection, LOG_FIELDS),
      this.ensureCollection(this.settingsCollection, SETTINGS_FIELDS),
      this.ensureCollection(this.schedulesCollection, SCHEDULE_FIELDS),
      this.ensureCollection(this.scheduleRunsCollection, SCHEDULE_RUN_FIELDS, SCHEDULE_RUN_INDEXES),
      this.ensureCollection(this.tokenPurchasesCollection, TOKEN_PURCHASE_FIELDS, TOKEN_PURCHASE_INDEXES),
      this.ensureCollection(this.materialsCollection, MATERIAL_FIELDS),
    ]);
  }

  /* ---------------- Material ---------------- */

  async listMaterials() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk material.");
    return this.pb.collection(this.materialsCollection).getFullList({ sort: "item_id" });
  }

  async createMaterial(material) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk material.");
    return this.pb.collection(this.materialsCollection).create(material);
  }

  async updateMaterial(itemId, patch) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk material.");
    const record = await this.pb.collection(this.materialsCollection).getFirstListItem(`item_id="${escapeFilter(itemId)}"`);
    return this.pb.collection(this.materialsCollection).update(record.id, patch);
  }

  /* ---------------- Recurring schedules ---------------- */

  async listSchedules() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk jadwal bot.");
    const records = await this.pb.collection(this.schedulesCollection).getFullList({ sort: "next_run_at" });
    return records.map((record) => ({
      ...record,
      weekdays: record.weekdays ? JSON.parse(record.weekdays) : [],
      active: Boolean(record.active),
    }));
  }

  async updateSchedule(scheduleId, patch) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk jadwal bot.");
    return this.pb.collection(this.schedulesCollection).update(scheduleId, {
      ...patch,
      updated_at: new Date().toISOString(),
    });
  }

  async deleteSchedule(scheduleId) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk jadwal bot.");
    await this.pb.collection(this.schedulesCollection).delete(scheduleId);
  }

  async listScheduleRuns(limit = 500) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk riwayat jadwal bot.");
    const records = await this.pb.collection(this.scheduleRunsCollection).getList(1, Math.min(Number(limit) || 500, 500), {
      sort: "-scheduled_for",
    });
    return records.items;
  }

  async listPendingScheduleReminders() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk pengingat jadwal bot.");
    const staleClaimBefore = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    return this.pb.collection(this.scheduleRunsCollection).getFullList({
      filter: `(reminder_status = "PENDING" && reminder_sent_at = "") || (reminder_status = "SENDING" && reminder_claimed_at < "${staleClaimBefore}")`,
      sort: "scheduled_for",
    });
  }

  async listOpenScheduleRuns() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk riwayat jadwal bot.");
    const since = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
    return this.pb.collection(this.scheduleRunsCollection).getFullList({
      filter: `status = "CREATED" && ticket_id != "" && completion != "DONE" && completion != "CANCELLED" && scheduled_for >= "${since}"`,
      sort: "scheduled_for",
    });
  }

  async findScheduleRun(runKey) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk riwayat jadwal bot.");
    try {
      return await this.pb.collection(this.scheduleRunsCollection)
        .getFirstListItem(`run_key="${escapeFilter(runKey)}"`);
    } catch (error) {
      if (error?.status === 404 || error?.response?.code === 404) return null;
      throw error;
    }
  }

  async ensureScheduleRun(run) {
    const existing = await this.findScheduleRun(run.run_key);
    if (existing) return existing;
    try {
      return await this.pb.collection(this.scheduleRunsCollection).create(run);
    } catch (error) {
      if (error?.status === 400 || error?.status === 409 || error?.response?.code === 400 || error?.response?.code === 409) {
        const duplicate = await this.findScheduleRun(run.run_key);
        if (duplicate) return duplicate;
      }
      throw error;
    }
  }

  async updateScheduleRun(runId, patch) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk riwayat jadwal bot.");
    return this.pb.collection(this.scheduleRunsCollection).update(runId, {
      ...patch,
      updated_at: new Date().toISOString(),
    });
  }

  async findTicketByScheduleRunId(runKey) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk ticket jadwal bot.");
    try {
      const record = await this.pb.collection(this.ticketsCollection)
        .getFirstListItem(`schedule_run_id="${escapeFilter(runKey)}"`);
      return ticketFromRecord(record);
    } catch (error) {
      if (error?.status === 404 || error?.response?.code === 404) return null;
      throw error;
    }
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

  async listTicketsStrict() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk memeriksa ticket.");
    const records = await this.pb.collection(this.ticketsCollection).getFullList({
      sort: "created_at",
      requestKey: null,
    });
    return records.map(ticketFromRecord);
  }

  async findTicket(ticketId) {
    if (!this.pb) return null;
    try {
      const record = await this.pb
        .collection(this.ticketsCollection)
        .getFirstListItem(`ticket_id="${escapeFilter(ticketId)}"`);
      return ticketFromRecord(record);
    } catch (error) {
      if (isPocketBaseNotFound(error)) return null;
      throw error;
    }
  }

  async findDuplicateTicket({ messageId, chatId, senderId, rawMessage, now = new Date() }) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk memeriksa duplikasi ticket.");
    const collection = this.pb.collection(this.ticketsCollection);
    if (messageId) {
      try {
        return ticketFromRecord(await collection.getFirstListItem(`message_id="${escapeFilter(messageId)}"`, { requestKey: null }));
      } catch (error) {
        if (!isPocketBaseNotFound(error)) throw error;
      }
    }
    if (!chatId || !senderId || !rawMessage) return null;
    const nowMs = now.getTime();
    const since = new Date(nowMs - 5 * 60 * 1000).toISOString();
    const records = await collection.getFullList({
      filter: `group_id="${escapeFilter(chatId)}" && source_sender_id="${escapeFilter(senderId)}" && source_recorded_at >= "${since}" && source_recorded_at <= "${now.toISOString()}"`,
      sort: "-source_recorded_at",
      requestKey: null,
    });
    const match = records.find((record) => {
      const age = nowMs - Date.parse(record.source_recorded_at);
      return record.group_id === chatId && record.source_sender_id === senderId &&
        record.source_message === rawMessage && age >= 0 && age <= 5 * 60 * 1000;
    });
    return match ? ticketFromRecord(match) : null;
  }

  async createTicket(ticket) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk ticket.");
    const data = { ...ticket };
    const photos = Array.isArray(data.photos) ? [...data.photos] : [];
    if (!photos.length && data.photo) photos.push(data.photo);
    delete data.photos;
    delete data.photo;

    let payload = data;
    if (photos.length) {
      const formData = new FormData();
      for (const [key, value] of Object.entries(data)) {
        if (value !== undefined && value !== null) formData.append(key, String(value));
      }
      for (const photo of photos) {
        formData.append("photos", ticketPhotoFile(ticket.ticket_id, photo));
      }
      payload = formData;
    }

    const record = await this.pb.collection(this.ticketsCollection).create(payload);
    return ticketFromRecord(record);
  }

  /** Kunci "form_id|slot" untuk checklist yang sudah terisi pada tanggal tersebut (termasuk slot mingguan). */
  async listChecklistFilled(date, weekSlot) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk checklist.");
    const records = await this.pb.collection("checklist_entries").getFullList({
      filter: `date="${escapeFilter(date)}" || slot="${escapeFilter(weekSlot)}"`,
      fields: "form_id,slot",
    });
    return new Set(records.map((record) => `${record.form_id}|${record.slot}`));
  }

  async listTokenRoomNames() {
    if (!this.pb || !(await this.ensureAuth())) throw new Error("Database room tidak tersedia.");
    const records = await this.pb.collection(this.roomsCollection).getFullList({
      filter: 'room_name != "" || kwh_room_name != ""',
      fields: "room_name,room_short,room_id,kwh_room_name",
    });
    return records.flatMap((record) => {
      const fullName = String(record.room_name || "").trim();
      const electricityName = String(record.kwh_room_name || "").trim();
      const shortName = String(record.room_short || "").trim() || String(record.room_id || "").trim();
      const roomName = fullName || electricityName;
      if (!roomName) return [];
      return [fullName, shortName, electricityName]
        .filter(Boolean)
        .map((name) => ({ name, room_name: roomName }));
    });
  }

  async getTokenAdminFee() {
    try {
      const record = await this.pb
        .collection(this.tokenBalanceCollection || "bot_token_balance")
        .getFirstListItem('key="admin_fee"');
      const fee = Number(record.admin_fee);
      return Number.isSafeInteger(fee) && fee > 0 ? fee : 0;
    } catch (error) {
      if (isPocketBaseNotFound(error)) return 0;
      throw error;
    }
  }

  async createTokenPurchase(purchase) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk pembelian token.");
    const collection = this.pb.collection(this.tokenPurchasesCollection);
    if (purchase.message_id) {
      try {
        const existing = await collection.getFirstListItem(
          `message_id="${escapeFilter(purchase.message_id)}"`,
        );
        return { purchase: existing, created: false };
      } catch (error) {
        if (!isPocketBaseNotFound(error)) throw error;
      }
    }

    const data = { ...purchase, admin_fee: await this.getTokenAdminFee() };
    const photo = data.photo;
    delete data.photo;
    let payload = data;
    if (photo) {
      const formData = new FormData();
      for (const [key, value] of Object.entries(data)) {
        if (value !== undefined && value !== null) formData.append(key, String(value));
      }
      formData.append("photo", ticketPhotoFile("token-purchase", photo));
      payload = formData;
    }

    try {
      const record = await collection.create(payload);
      return { purchase: record, created: true };
    } catch (error) {
      if (!purchase.message_id) throw error;
      try {
        const existing = await collection.getFirstListItem(
          `message_id="${escapeFilter(purchase.message_id)}"`,
        );
        return { purchase: existing, created: false };
      } catch (lookupError) {
        if (!isPocketBaseNotFound(lookupError)) throw lookupError;
        throw error;
      }
    }
  }

  async attachPhotoToTicket(ticketId, photo) {
    if (!this.pb) return null;
    const ticket = await this.findTicket(ticketId);
    if (!ticket || ticket.photos.length >= BOT_CONFIG.MAX_TICKET_PHOTOS) return null;

    const formData = new FormData();
    formData.append("photos+", ticketPhotoFile(ticketId, photo));
    const record = await this.pb.collection(this.ticketsCollection).update(ticket.id, formData);
    return ticketFromRecord(record);
  }

  async updateTicketFromDashboard(ticketId, input) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk ticket.");
    const ticket = await this.findTicket(ticketId);
    if (!ticket) return { ok: false, error: "Ticket tidak ditemukan.", status: 404 };
    const current = normalizeStatus(ticket.status);
    const target = normalizeStatus(input.status);
    if (current !== normalizeStatus(input.expectedStatus)) {
      return { ok: false, error: "Status ticket berubah. Muat ulang ticket sebelum menyimpan.", status: 409 };
    }
    if (!target || !BOT_CONFIG.STATUSES.includes(target)) {
      return { ok: false, error: "Status ticket tidak valid.", status: 400 };
    }
    if (target !== current && !(BOT_CONFIG.ALLOWED_TRANSITIONS[current] || []).includes(target)) {
      return { ok: false, error: `Status ${current} tidak bisa diubah ke ${target}.`, status: 400 };
    }
    const photos = input.photos || [];
    if (ticket.photos.length + photos.length > BOT_CONFIG.MAX_TICKET_PHOTOS) {
      return { ok: false, error: `Maksimal ${BOT_CONFIG.MAX_TICKET_PHOTOS} foto atau video per ticket.`, status: 400 };
    }
    const stamp = nowLocal(config.timezone);
    const note = input.note.trim();
    const completion = target === "SELESAI";
    const hasUpdate = Boolean(note || photos.length || (completion && current !== target));
    const patch = {
      status: target,
      pic: input.pic.trim(),
      updated_at: stamp,
      updated_by: input.author,
    };
    if (target !== current && (completion || target === "DIBATALKAN")) patch.closed_at = stamp;
    if (target !== current && target === "BARU") patch.closed_at = "";
    if (note && (completion || target === "DIBATALKAN")) patch.resolution = note;
    const updates = [...(ticket.progress_updates || [])];
    let update;
    if (hasUpdate) {
      update = {
        id: randomUUID(),
        kind: completion ? "completion" : "progress",
        note: note || (completion ? "Pekerjaan diselesaikan" : "Dokumentasi ditambahkan"),
        author: input.author,
        author_phone: "",
        group_id: "",
        created_at: stamp,
        created_record_at: new Date().toISOString(),
        message_id: "",
        photos: [],
      };
      updates.push(update);
      patch.progress_updates = JSON.stringify(updates);
    }
    let payload = patch;
    if (photos.length) {
      const form = new FormData();
      for (const [key, value] of Object.entries(patch)) form.append(key, value);
      for (const photo of photos) {
        const file = ticketPhotoFile(ticketId, photo);
        update.photos.push(file.name);
        form.append("photos+", file);
      }
      form.set("progress_updates", JSON.stringify(updates));
      payload = form;
    }
    const collection = this.pb.collection(this.ticketsCollection);
    let record = await collection.update(ticket.id, payload);
    if (photos.length) {
      record = await persistStoredProgressPhotoNames(collection, ticket, record, updates, update.id, photos.length);
    }
    return { ok: true, ticket: ticketFromRecord(record) };
  }

  async createTicketUpdate(ticketId, input = {}) {
    if (!this.pb) return null;
    const ticket = await this.findTicket(ticketId);
    if (!ticket) return null;
    const photos = Array.isArray(input.photos) ? input.photos : [];
    if (ticket.photos.length + photos.length > BOT_CONFIG.MAX_TICKET_PHOTOS) {
      throw new Error(`Ticket ${ticketId} sudah mencapai batas ${BOT_CONFIG.MAX_TICKET_PHOTOS} foto dokumentasi.`);
    }

    const timestamp = String(input.created_at || nowLocal(config.timezone));
    const update = {
      id: randomUUID(),
      kind: "progress",
      note: String(input.note || ""),
      author: String(input.author || ""),
      author_phone: String(input.author_phone || ""),
      group_id: String(input.group_id || ""),
      created_at: timestamp,
      created_record_at: new Date().toISOString(),
      message_id: String(input.message_id || ""),
      photos: [],
    };
    const updates = [...(ticket.progress_updates || []), update];
    const patch = {
      progress_updates: JSON.stringify(updates),
      updated_at: timestamp,
      updated_by: update.author,
    };

    let payload = patch;
    if (photos.length) {
      const formData = new FormData();
      for (const [key, value] of Object.entries(patch)) formData.append(key, value);
      for (const photo of photos) {
        const file = ticketPhotoFile(ticketId, photo);
        update.photos.push(file.name);
        formData.append("photos+", file);
      }
      formData.set("progress_updates", JSON.stringify(updates));
      payload = formData;
    }

    let record = await this.pb.collection(this.ticketsCollection).update(ticket.id, payload);
    if (photos.length) {
      record = await persistStoredProgressPhotoNames(
        this.pb.collection(this.ticketsCollection),
        ticket,
        record,
        updates,
        update.id,
        photos.length,
      );
    }
    return ticketFromRecord(record);
  }

  async completeTicket(ticketId, input = {}) {
    if (!this.pb) return null;
    const ticket = await this.findTicket(ticketId);
    if (!ticket) return null;

    const photos = Array.isArray(input.photos) ? input.photos : [];
    if (ticket.photos.length + photos.length > BOT_CONFIG.MAX_TICKET_PHOTOS) {
      throw new Error(`Ticket ${ticketId} sudah mencapai batas ${BOT_CONFIG.MAX_TICKET_PHOTOS} foto dokumentasi.`);
    }

    const timestamp = String(input.created_at || nowLocal(config.timezone));
    const update = {
      id: randomUUID(),
      kind: "completion",
      note: String(input.note || "Pekerjaan diselesaikan"),
      author: String(input.author || ""),
      author_phone: String(input.author_phone || ""),
      group_id: String(input.group_id || ""),
      created_at: timestamp,
      created_record_at: new Date().toISOString(),
      message_id: String(input.message_id || ""),
      photos: [],
    };
    const updates = [...(ticket.progress_updates || []), update];
    const patch = {
      status: "SELESAI",
      closed_at: timestamp,
      updated_at: timestamp,
      updated_by: update.author,
      progress_updates: JSON.stringify(updates),
    };
    if (input.note) patch.resolution = String(input.note);

    let payload = patch;
    if (photos.length) {
      const formData = new FormData();
      for (const [key, value] of Object.entries(patch)) formData.append(key, value);
      for (const photo of photos) {
        const file = ticketPhotoFile(ticketId, photo);
        update.photos.push(file.name);
        formData.append("photos+", file);
      }
      formData.set("progress_updates", JSON.stringify(updates));
      payload = formData;
    }

    let record = await this.pb.collection(this.ticketsCollection).update(ticket.id, payload);
    if (photos.length) {
      record = await persistStoredProgressPhotoNames(
        this.pb.collection(this.ticketsCollection),
        ticket,
        record,
        updates,
        update.id,
        photos.length,
      );
    }
    return ticketFromRecord(record);
  }

  async attachPhotoToTicketUpdate(ticketId, updateId, photo) {
    if (!this.pb) return null;
    const ticket = await this.findTicket(ticketId);
    if (!ticket || ticket.photos.length >= BOT_CONFIG.MAX_TICKET_PHOTOS) return null;
    const currentUpdates = ticket.progress_updates || [];
    const updateIndex = currentUpdates.findIndex((item) => item.id === updateId);
    if (updateIndex < 0) return null;

    const updates = currentUpdates.map((item) => ({ ...item, photos: [...item.photos] }));
    const formData = new FormData();
    const file = ticketPhotoFile(ticketId, photo);
    updates[updateIndex].photos.push(file.name);
    formData.append("progress_updates", JSON.stringify(updates));
    formData.append("photos+", file);
    let record = await this.pb.collection(this.ticketsCollection).update(ticket.id, formData);
    record = await persistStoredProgressPhotoNames(
      this.pb.collection(this.ticketsCollection),
      ticket,
      record,
      updates,
      updateId,
      1,
    );
    return ticketFromRecord(record);
  }

  async updateTicket(ticketId, patch) {
    if (!this.pb) return null;
    const existing = await this.findTicket(ticketId);
    if (!existing) return null;
    const record = await this.pb.collection(this.ticketsCollection).update(existing.id, patch);
    return ticketFromRecord(record);
  }

  /** Nomor ticket berikutnya: tkt + MM + YYYY + nomor urut bulanan. */
  async nextTicketId(_type, date = new Date(), timezone = config.timezone || BOT_CONFIG.TIMEZONE) {
    const head = `${BOT_CONFIG.TICKET_ID_PREFIX}${monthYearKey(timezone, date)}`;
    const tickets = await this.listTickets();
    let max = 0;
    for (const ticket of tickets) {
      const id = String(ticket.ticket_id || "");
      if (!id.toLowerCase().startsWith(head)) continue;
      const suffix = id.slice(head.length);
      if (!/^\d+$/.test(suffix)) continue;
      const number = Number(suffix);
      if (Number.isSafeInteger(number) && number > max) max = number;
    }
    return `${head}${max + 1}`;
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

  async getSettings({ strict = false } = {}) {
    const defaults = { ...BOT_CONFIG.DEFAULT_SETTINGS };
    if (!this.pb) {
      if (strict) throw new Error("PocketBase belum dikonfigurasi untuk pengaturan bot.");
      return defaults;
    }
    try {
      if (strict && !(await this.ensureAuth())) throw new Error("Autentikasi PocketBase untuk pengaturan bot gagal.");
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
      if (strict) throw error;
      console.warn("[bot] getSettings gagal:", error.message);
      return defaults;
    }
  }

  async saveSettings(patch) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi untuk pengaturan bot.");
    const stamp = nowLocal();
    for (const [key, value] of Object.entries(patch || {})) {
      const serialized = JSON.stringify(value);
      let existing;
      try {
        existing = await this.pb
          .collection(this.settingsCollection)
          .getFirstListItem(`key="${escapeFilter(key)}"`);
      } catch (error) {
        if (!isPocketBaseNotFound(error)) throw error;
      }
      if (existing) {
        await this.pb.collection(this.settingsCollection).update(existing.id, {
          value: serialized,
          updated_at: stamp,
        });
      } else {
        await this.pb.collection(this.settingsCollection).create({ key, value: serialized, updated_at: stamp });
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
