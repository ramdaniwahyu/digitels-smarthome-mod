import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";
import { OVERDUE_REMINDER_DELAY_MS, nextScheduleOccurrence, scheduleDueAt } from "../shared/bot-schedules.js";
import {
  CHECKLIST_REPEAT_AFTER_HOURS,
  CHECKLIST_SHIFTS,
  checklistDateKey,
  checklistDueForms,
  checklistReminderText,
  checklistSlot,
  checklistWeekStart,
  currentChecklistShift,
} from "../shared/checklists.js";
import { BOT_CONFIG, dispatchCommand, nowInTimezone, nowLocal, parseMessage, resolveCommand, summaryText } from "./commands.js";
import config from "./config.js";
import { GoogleNestNotifier } from "./googleNestNotifier.js";
import { VIDEO_INPUT_MAX_BYTES, VIDEO_INPUT_TYPES, VIDEO_OUTPUT_MAX_BYTES, compressImage, compressVideo } from "./media.js";
import { formatTokenAmount, parseTokenPurchaseMessage } from "./token-purchases.js";

const WHATSAPP_STATES = {
  DISCONNECTED: "DISCONNECTED",
  CONNECTING: "CONNECTING",
  SCANNING: "SCANNING",
  AUTH_REQUIRED: "AUTH_REQUIRED",
  AUTHENTICATED: "AUTHENTICATED",
  READY: "READY",
  FAILED: "FAILED",
  UNAVAILABLE: "UNAVAILABLE",
};

const CHROMIUM_PROFILE_LOCKS = ["SingletonLock", "SingletonCookie", "SingletonSocket"];
const READINESS_TIMEOUT_MS = 120_000;
const SEND_TIMEOUT_MS = 30_000;
const SEND_READY_TIMEOUT_MS = 45_000;
const MIN_SEND_DELAY_MS = 3_000;
const MAX_SEND_DELAY_MS = 10_000;
const FORWARD_MODULE_TIMEOUT_MS = 10_000;
const MAX_TICKET_PHOTO_BYTES = 8 * 1024 * 1024;
const TICKET_PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const TICKET_CREATION_COMMANDS = new Set(["ticket", "maintenance", "report"]);
const TICKET_UPDATE_COMMANDS = new Set(["update", "done"]);
const RECORDING_COMMANDS = new Set([
  ...TICKET_CREATION_COMMANDS,
  ...TICKET_UPDATE_COMMANDS,
  "pic",
  "batal",
  "usematerial",
  "addmaterial",
]);
const TICKET_REFERENCE_COMMANDS = new Set(["status", "update", "pic", "done", "batal"]);
const RECENT_TICKET_PHOTO_WINDOW_MS = 10 * 60 * 1000;

export async function prepareWhatsAppForward(client) {
  if (typeof client?.pupPage?.evaluate !== "function") {
    throw new Error("Halaman WhatsApp tidak tersedia untuk penerusan.");
  }
  let timeout;
  try {
    // WhatsApp Web memuat modul forward secara lazy pada beberapa sesi.
    await Promise.race([
      client.pupPage.evaluate(async () => {
        let forward = window.require("WAWebChatForwardMessage");
        if (typeof forward?.forwardMessages !== "function") {
          const bundle = window.require("WAWebForwardMessageFlowLoadable");
          if (typeof bundle?.requireBundle !== "function") {
            throw new Error("Modul penerusan WhatsApp tidak tersedia.");
          }
          await bundle.requireBundle();
          forward = window.require("WAWebChatForwardMessage");
        }
        if (typeof forward?.forwardMessages !== "function") {
          throw new Error("Modul penerusan WhatsApp gagal dimuat.");
        }
      }),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Memuat modul penerusan WhatsApp melewati batas waktu.")), FORWARD_MODULE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

function quotedTicketId(message) {
  if (message?.fromMe !== true) return "";
  const ids = String(message.body || message.caption || "").match(/\btkt\d+\b/gi) || [];
  const uniqueIds = new Map(ids.map((id) => [id.toLowerCase(), id]));
  return uniqueIds.size === 1 ? uniqueIds.keys().next().value : "";
}

function normalizePhotoMimeType(value) {
  const mimeType = String(value || "").split(";")[0].trim().toLowerCase();
  return mimeType === "image/jpg" ? "image/jpeg" : mimeType;
}

function isValidImageData(buffer, mimeType) {
  if (mimeType === "image/jpeg") {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === "image/png") {
    return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (mimeType === "image/webp") {
    return buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WEBP";
  }
  if (mimeType === "image/gif") {
    return buffer.toString("ascii", 0, 6) === "GIF87a" ||
      buffer.toString("ascii", 0, 6) === "GIF89a";
  }
  return false;
}

function isValidVideoData(buffer) {
  if (buffer.length < 12) return false;
  return buffer.toString("ascii", 4, 8) === "ftyp" || buffer.readUInt32BE(0) === 0x1a45dfa3;
}

export async function downloadPhotoAttachment(message, { allowVideo = false } = {}) {
  if (!message.hasMedia) return { photo: null };
  const allowedMessageTypes = allowVideo ? ["album", "image", "document", "video"] : ["album", "image", "document"];
  if (!allowedMessageTypes.includes(message.type)) {
    return { error: allowVideo
      ? "Lampiran harus berupa foto atau video."
      : "Lampiran harus berupa foto. Kirim sebagai gambar atau dokumen gambar." };
  }

  const declaredMimeType = normalizePhotoMimeType(message._data?.mimetype);
  const declaredIsVideo = allowVideo && VIDEO_INPUT_TYPES.has(declaredMimeType);
  if (declaredMimeType && !TICKET_PHOTO_TYPES.has(declaredMimeType) && !declaredIsVideo) {
    return { error: allowVideo
      ? "Lampiran harus berupa foto (JPEG, PNG, WebP, GIF) atau video (MP4, MOV, 3GP, WebM)."
      : "Lampiran harus berupa foto JPEG, PNG, WebP, atau GIF." };
  }

  const media = await message.downloadMedia();
  if (!media?.data) {
    return { error: "WhatsApp tidak menyediakan data lampiran ini. Kirim ulang lampirannya." };
  }
  const mimeType = normalizePhotoMimeType(media.mimetype || declaredMimeType);
  const isVideo = allowVideo && VIDEO_INPUT_TYPES.has(mimeType);
  if (!TICKET_PHOTO_TYPES.has(mimeType) && !isVideo) {
    return { error: allowVideo
      ? "Format lampiran tidak didukung. Gunakan foto atau video MP4/MOV."
      : "Format foto tidak didukung. Gunakan JPEG, PNG, WebP, atau GIF." };
  }

  const maxBytes = isVideo ? VIDEO_INPUT_MAX_BYTES : MAX_TICKET_PHOTO_BYTES;
  const limitLabel = isVideo ? "Ukuran video maksimal 64 MB." : "Ukuran foto maksimal 8 MB.";
  const encoded = String(media?.data || "");
  if (!encoded || encoded.length > Math.ceil(maxBytes * 4 / 3) + 4) {
    return { error: limitLabel };
  }

  const data = Buffer.from(encoded, "base64");
  if (data.length > maxBytes) {
    return { error: limitLabel };
  }

  if (isVideo) {
    if (!isValidVideoData(data)) return { error: "Lampiran tidak terbaca sebagai video yang valid." };
    try {
      const compressed = await compressVideo(data, mimeType);
      if (compressed.data.length > VIDEO_OUTPUT_MAX_BYTES) {
        return { error: "Video terlalu panjang. Kirim video yang lebih singkat (maks. sekitar 2 menit)." };
      }
      return { photo: compressed };
    } catch (error) {
      console.warn("[bot] kompresi video gagal:", error.message);
      return { error: "Video gagal diproses. Silakan kirim ulang atau gunakan video yang lebih singkat." };
    }
  }

  if (!isValidImageData(data, mimeType)) {
    return { error: "Lampiran tidak terbaca sebagai foto yang valid." };
  }

  return { photo: await compressImage(data, mimeType) };
}

function ticketAgeMs(ticket, now, timezone) {
  const recordCreatedAt = Date.parse(ticket.created_record_at || "");
  if (Number.isFinite(recordCreatedAt)) return now - recordCreatedAt;

  const localCreatedAt = String(ticket.created_at || "").trim();
  const match = localCreatedAt.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
  if (!match) {
    const parsedCreatedAt = Date.parse(localCreatedAt);
    return Number.isFinite(parsedCreatedAt) ? now - parsedCreatedAt : Number.NaN;
  }

  const [, year, month, day, hour, minute, second] = match;
  const createdWallTime = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  const nowParts = nowInTimezone(new Date(now), timezone);
  const nowWallTime = Date.UTC(
    Number(nowParts.year),
    Number(nowParts.month) - 1,
    Number(nowParts.day),
    nowParts.hour,
    nowParts.minute,
    nowParts.second,
  );
  return nowWallTime - createdWallTime;
}

function processUsesChromiumProfile(profilePath) {
  let processes;
  try {
    processes = fs.readdirSync("/proc");
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }

  for (const pid of processes) {
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
    let commandLine;
    try {
      commandLine = fs.readFileSync(path.join("/proc", pid, "cmdline"), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    if (commandLine.includes(profilePath)) return true;
  }
  return false;
}

function clearStaleChromiumLocks(profilePath) {
  const lockPaths = [];
  for (const name of CHROMIUM_PROFILE_LOCKS) {
    const lockPath = path.join(profilePath, name);
    let lockStat;
    try {
      lockStat = fs.lstatSync(lockPath);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    if (!lockStat.isSymbolicLink()) {
      throw new Error(`Chromium lock ${name} is not a symlink; refusing to remove it.`);
    }
    lockPaths.push(lockPath);
  }

  if (!lockPaths.length) return false;
  if (processUsesChromiumProfile(profilePath)) {
    throw new Error("Profil Chromium masih digunakan oleh proses lain; lock tidak diubah.");
  }

  const socketPath = path.join(profilePath, "SingletonSocket");
  try {
    const socketTarget = fs.readlinkSync(socketPath);
    const socketTargetPath = path.resolve(profilePath, socketTarget);
    try {
      fs.lstatSync(socketTargetPath);
      throw new Error("Socket Chromium masih aktif; lock tidak diubah.");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  for (const lockPath of lockPaths) fs.unlinkSync(lockPath);
  return true;
}

function firstWhatsAppName(...values) {
  for (const value of values) {
    const name = String(value || "").replace(/\s+/g, " ").trim();
    if (!name || /^(unknown|undefined|null)$/i.test(name)) continue;
    if (/^[+\d\s().-]+$/.test(name) || /^\d+@(c|g)\.us$/i.test(name)) continue;
    return name;
  }
  return "";
}

function needsWhatsAppNameRefresh(value) {
  const name = firstWhatsAppName(value).toLowerCase();
  return !name || ["anggota grup", "pengguna whatsapp", "grup whatsapp"].includes(name);
}

/**
 * Pembungkus whatsapp-web.js.
 *
 * Mengelola siklus hidup sesi WhatsApp (start / stop / logout), memproses
 * pesan masuk menjadi ticket, dan membalas pesan grup.
 */
export class WhatsAppService {
  constructor({
    store,
    logger = console,
    random = Math.random,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    sendTimeoutMs = SEND_TIMEOUT_MS,
    sendReadyTimeoutMs = SEND_READY_TIMEOUT_MS,
    reconnectInitialDelayMs = 5000,
    reconnectMaxDelayMs = 300_000,
    speakerNotifier,
  }) {
    this.store = store;
    this.logger = logger;
    this.speakerNotifier = speakerNotifier || new GoogleNestNotifier({ logger });
    this.random = random;
    this.sleep = sleep;
    this.sendTimeoutMs = Math.max(1, Number(sendTimeoutMs) || SEND_TIMEOUT_MS);
    this.sendReadyTimeoutMs = Math.max(1, Number(sendReadyTimeoutMs) || SEND_READY_TIMEOUT_MS);
    this.sendQueue = Promise.resolve();
    this.sendQueueVersion = 0;
    this.reconnectInitialDelayMs = Math.max(1, Number(reconnectInitialDelayMs) || 5000);
    this.reconnectMaxDelayMs = Math.max(
      this.reconnectInitialDelayMs,
      Number(reconnectMaxDelayMs) || 300_000,
    );
    this.reconnectAttempts = 0;
    this.reconnectEnabled = false;
    this.reconnectTimer = null;
    this.readinessTimer = null;
    this.client = null;
    this.state = WHATSAPP_STATES.DISCONNECTED;
    this.qrDataUrl = "";
    this.qrRaw = "";
    this.phoneNumber = "";
    this.pushName = "";
    this.connectedAt = "";
    this.lastError = "";
    this.lastMessageAt = "";
    this.receivedCount = 0;
    this.starting = false;
    this.messageQueues = new Map();
    this.ticketCreationQueues = new Map();
    this.lifecycleId = 0;
    this.moduleLoadError = "";
    this.processedMessageIds = new Map();
    this.forwardedTokenMessageIds = new Map();
    this.listeners = [];
    this.lastKnownGroupId = "";
    this.allowedGroupIds = new Set();
    this.allowedGroupIdsUpdatedAt = 0;
    this.lastSummaryDate = "";
    this.summaryTimer = null;
    this.scheduleTimer = null;
    this.scheduleTickInFlight = false;
    this.checklistTickInFlight = false;
    this.ticketHistoryPause = null;
    this.ticketHistoryResume = null;
    this.ticketNamesRefresh = null;
  }

  startScheduleScheduler() {
    if (this.scheduleTimer) return;
    this.scheduleTimer = setInterval(() => {
      this.processSchedules().catch((error) => {
        this.logger.error?.("[bot] pemrosesan jadwal gagal:", error.message);
      });
      this.processChecklistReminders().catch((error) => {
        this.logger.error?.("[bot] pengingat checklist gagal:", error.message);
      });
    }, 15 * 1000);
    if (this.scheduleTimer.unref) this.scheduleTimer.unref();
    this.processSchedules().catch((error) => {
      this.logger.error?.("[bot] pemrosesan jadwal gagal:", error.message);
    });
  }

  /* ---------------- lifecycle ---------------- */

  status() {
    return {
      state: this.state,
      qr: this.qrDataUrl,
      phone: this.phoneNumber,
      push_name: this.pushName,
      connected_at: this.connectedAt,
      last_error: this.lastError || this.moduleLoadError,
      last_message_at: this.lastMessageAt,
      received_count: this.receivedCount,
      module_available: !this.moduleLoadError,
      reconnect_attempts: this.reconnectAttempts,
      reconnect_pending: Boolean(this.reconnectTimer),
    };
  }

  async loadWhatsAppModule() {
    if (this.moduleLoadError) return null;
    try {
      const mod = await import("whatsapp-web.js");
      return mod.default || mod;
    } catch (error) {
      this.moduleLoadError = `whatsapp-web.js tidak bisa dimuat: ${error.message}`;
      this.state = WHATSAPP_STATES.UNAVAILABLE;
      this.logger.error?.("[bot]", this.moduleLoadError);
      return null;
    }
  }

  async start({ automatic = false } = {}) {
    if (!automatic) {
      this.cancelReconnect();
      this.reconnectEnabled = true;
      this.reconnectAttempts = 0;
      this.lastError = "";
    }
    if (this.client) return this.status();
    if (this.starting) return this.status();
    const lifecycleId = ++this.lifecycleId;
    let client = null;
    this.starting = true;

    try {
      const whatsappWeb = await this.loadWhatsAppModule();
      if (lifecycleId !== this.lifecycleId) return this.status();
      if (!whatsappWeb) {
        this.starting = false;
        return this.status();
      }

      fs.mkdirSync(config.sessionDir, { recursive: true });
      const profilePath = path.join(config.sessionDir, `session-${config.sessionName}`);
      fs.mkdirSync(profilePath, { recursive: true });
      if (clearStaleChromiumLocks(profilePath)) {
        this.logger.warn?.("[bot] membersihkan lock Chromium yang sudah tidak aktif");
      }

      const puppeteerOptions = {
        headless: config.puppeteerHeadless,
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
          "--disable-gpu",
          "--no-first-run",
          "--no-zygote",
        ],
      };
      if (config.puppeteerExecutablePath) {
        puppeteerOptions.executablePath = config.puppeteerExecutablePath;
      }

      client = new whatsappWeb.Client({
        authStrategy: new whatsappWeb.LocalAuth({
          clientId: config.sessionName,
          dataPath: config.sessionDir,
        }),
        puppeteer: puppeteerOptions,
      });

      this.client = client;
      this.state = WHATSAPP_STATES.CONNECTING;
      this.phoneNumber = "";
      this.pushName = "";
      this.connectedAt = "";
      const isCurrentClient = () =>
        lifecycleId === this.lifecycleId && this.client === client;
      const clearReadinessTimeout = () => {
        if (this.readinessTimer) {
          clearTimeout(this.readinessTimer);
          this.readinessTimer = null;
        }
      };
      const startReadinessTimeout = () => {
        if (this.readinessTimer) return;
        this.readinessTimer = setTimeout(() => {
          this.readinessTimer = null;
          if (!isCurrentClient()) return;
          this.lifecycleId += 1;
          this.starting = false;
          this.client = null;
          this.state = WHATSAPP_STATES.DISCONNECTED;
          this.lastError = `WhatsApp tidak mencapai status READY dalam ${READINESS_TIMEOUT_MS / 1000} detik.`;
          this.qrDataUrl = "";
          this.qrRaw = "";
          this.phoneNumber = "";
          this.pushName = "";
          this.connectedAt = "";
          this.stopSummaryScheduler();
          this.logger.warn?.("[bot]", this.lastError);
          this.emitEvent("connection_timeout", { error: this.lastError });
          client.destroy()
            .catch((error) => {
              this.logger.warn?.("[bot] destroy setelah timeout:", error.message);
            })
            .finally(() => this.scheduleReconnect(this.lastError));
        }, READINESS_TIMEOUT_MS);
        if (this.readinessTimer.unref) this.readinessTimer.unref();
      };
      this.emitEvent("connecting");

      client.on("qr", (qr) => {
        if (!isCurrentClient() || this.state === WHATSAPP_STATES.READY) return;
        this.qrRaw = qr || "";
        this.qrDataUrl = "";
        this.state = WHATSAPP_STATES.AUTH_REQUIRED;
        clearReadinessTimeout();
        if (this.qrRaw) {
          QRCode.toDataURL(this.qrRaw, { width: 320, margin: 1 })
            .then((url) => {
              if (!isCurrentClient() || this.qrRaw !== qr) return;
              this.qrDataUrl = url;
              this.emitEvent("qr", { qr: url });
            })
            .catch((error) => {
              if (!isCurrentClient() || this.qrRaw !== qr) return;
              this.lastError = `QR WhatsApp gagal dibuat: ${error.message}`;
              this.logger.error?.("[bot]", this.lastError);
              this.emitEvent("qr_error", { error: this.lastError });
            });
        }
        this.logger.log?.("[bot] QR siap - pindai dari WhatsApp > Perangkat Tertaut");
        this.emitEvent("auth_required");
      });

      client.on("loading_screen", (percent, message) => {
        if (!isCurrentClient() || this.state === WHATSAPP_STATES.READY) return;
        this.state = WHATSAPP_STATES.SCANNING;
        startReadinessTimeout();
        this.emitEvent("scanning", { percent, message });
      });

      client.on("authenticated", () => {
        if (!isCurrentClient() || this.state === WHATSAPP_STATES.READY) return;
        this.state = WHATSAPP_STATES.AUTHENTICATED;
        startReadinessTimeout();
        this.logger.log?.("[bot] terautentikasi");
        this.emitEvent("authenticated");
      });

      client.on("auth_failure", (message) => {
        if (!isCurrentClient()) return;
        clearReadinessTimeout();
        this.resetMessageQueues();
        this.resetSendQueue();
        this.lifecycleId += 1;
        this.starting = false;
        this.cancelReconnect();
        this.reconnectEnabled = false;
        this.state = WHATSAPP_STATES.FAILED;
        this.lastError = `Autentikasi gagal: ${message}`;
        this.client = null;
        this.qrDataUrl = "";
        this.qrRaw = "";
        this.phoneNumber = "";
        this.pushName = "";
        this.connectedAt = "";
        this.stopSummaryScheduler();
        this.logger.error?.("[bot]", this.lastError);
        this.emitEvent("auth_failure", { error: this.lastError });
        client.destroy().catch((error) => {
          this.logger.warn?.("[bot] destroy setelah auth failure:", error.message);
        });
      });

      client.on("ready", () => {
        if (!isCurrentClient()) return;
        clearReadinessTimeout();
        this.resetMessageQueues();
        this.resetSendQueue();
        this.state = WHATSAPP_STATES.READY;
        this.reconnectAttempts = 0;
        this.lastError = "";
        this.connectedAt = new Date().toISOString();
        this.phoneNumber = client.info?.wid?.user || "";
        this.pushName = client.info?.pushname || "";
        this.qrDataUrl = "";
        this.qrRaw = "";
        this.logger.log?.("[bot] WhatsApp siap terhubung");
        this.startSummaryScheduler();
        this.ticketNamesRefresh = this.enrichTicketNames().catch((error) => {
          this.logger.warn?.("[bot] pengayaan nama ticket gagal:", error.message);
        }).finally(() => {
          this.ticketNamesRefresh = null;
        });
        this.emitEvent("ready", this.status());
      });

      client.on("disconnected", (reason) => {
        if (!isCurrentClient()) return;
        clearReadinessTimeout();
        this.resetMessageQueues();
        this.resetSendQueue();
        this.lifecycleId += 1;
        this.starting = false;
        this.client = null;
        const reasonText = String(reason || "tidak diketahui");
        const policyBlocked = /TOS_BLOCK|SMB_TOS_BLOCK|PROXYBLOCK/i.test(reasonText);
        this.state = policyBlocked ? WHATSAPP_STATES.FAILED : WHATSAPP_STATES.DISCONNECTED;
        this.lastError = policyBlocked
          ? `WhatsApp menolak koneksi (${reasonText}); retry otomatis dihentikan.`
          : `Terputus: ${reasonText}`;
        this.qrDataUrl = "";
        this.qrRaw = "";
        this.phoneNumber = "";
        this.pushName = "";
        this.connectedAt = "";
        this.stopSummaryScheduler();
        this.logger.warn?.("[bot]", this.lastError);
        this.emitEvent("disconnected", { reason });
        client.destroy()
          .catch((error) => {
            this.logger.warn?.("[bot] destroy setelah terputus:", error.message);
          })
          .finally(() => {
            if (!policyBlocked) this.scheduleReconnect(this.lastError);
          });
      });

      client.on("message", (message) => {
        if (!isCurrentClient()) return;
        this.handleMessage(message).catch((error) => {
          this.logger.error?.("[bot] handleMessage gagal:", error.message);
        });
      });

      let initializeTimeout;
      try {
        await Promise.race([
          client.initialize(),
          new Promise((resolve, reject) => {
            initializeTimeout = setTimeout(
              () => reject(new Error("WhatsApp tidak menyelesaikan inisialisasi dalam 120 detik.")),
              READINESS_TIMEOUT_MS,
            );
            if (initializeTimeout.unref) initializeTimeout.unref();
          }),
        ]);
      } finally {
        if (initializeTimeout) clearTimeout(initializeTimeout);
      }
      return this.status();
    } catch (error) {
      if (lifecycleId !== this.lifecycleId) return this.status();
      this.state = WHATSAPP_STATES.FAILED;
      this.lastError = error.message;
      if (this.client === client) this.client = null;
      this.qrDataUrl = "";
      this.qrRaw = "";
      this.phoneNumber = "";
      this.pushName = "";
      this.connectedAt = "";
      if (client) {
        try {
          await client.destroy();
        } catch (destroyError) {
          this.logger.warn?.("[bot] destroy setelah gagal start:", destroyError.message);
        }
      }
      this.logger.error?.("[bot] gagal start:", error.message);
      this.starting = false;
      this.scheduleReconnect(this.lastError);
      return this.status();
    } finally {
      if (lifecycleId === this.lifecycleId) this.starting = false;
    }
  }

  cancelReconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  scheduleReconnect(reason = "") {
    if (
      !this.reconnectEnabled ||
      this.reconnectTimer ||
      this.moduleLoadError ||
      this.client ||
      this.starting
    ) {
      return;
    }
    const attempt = this.reconnectAttempts + 1;
    const delayMs = Math.min(
      this.reconnectInitialDelayMs * 2 ** (attempt - 1),
      this.reconnectMaxDelayMs,
    );
    const lifecycleId = this.lifecycleId;
    this.reconnectAttempts = attempt;
    this.state = WHATSAPP_STATES.CONNECTING;
    this.emitEvent("reconnect_scheduled", { attempt, delay_ms: delayMs, reason });
    this.logger.warn?.(`[bot] mencoba ulang koneksi dalam ${delayMs} ms (percobaan ${attempt})`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (
        !this.reconnectEnabled ||
        lifecycleId !== this.lifecycleId ||
        this.client ||
        this.starting
      ) {
        return;
      }
      this.start({ automatic: true }).catch((error) => {
        this.logger.error?.("[bot] retry koneksi gagal:", error.message);
      });
    }, delayMs);
    if (this.reconnectTimer.unref) this.reconnectTimer.unref();
  }

  async stop() {
    this.lifecycleId += 1;
    this.resetMessageQueues();
    this.resetSendQueue();
    this.cancelReconnect();
    this.reconnectEnabled = false;
    this.reconnectAttempts = 0;
    if (this.readinessTimer) {
      clearTimeout(this.readinessTimer);
      this.readinessTimer = null;
    }
    this.starting = false;
    const client = this.client;
    this.client = null;
    this.state = WHATSAPP_STATES.DISCONNECTED;
    this.qrDataUrl = "";
    this.qrRaw = "";
    this.phoneNumber = "";
    this.pushName = "";
    this.connectedAt = "";
    this.lastError = "";
    this.stopSummaryScheduler();
    if (!client) {
      this.emitEvent("disconnected", { reason: "stopped" });
      return this.status();
    }
    try {
      await client.destroy();
    } catch (error) {
      this.logger.warn?.("[bot] destroy:", error.message);
    }
    this.emitEvent("disconnected", { reason: "stopped" });
    return this.status();
  }

  async logout() {
    this.lifecycleId += 1;
    this.resetMessageQueues();
    this.resetSendQueue();
    this.cancelReconnect();
    this.reconnectEnabled = false;
    this.reconnectAttempts = 0;
    if (this.readinessTimer) {
      clearTimeout(this.readinessTimer);
      this.readinessTimer = null;
    }
    this.starting = false;
    const client = this.client;
    this.client = null;
    if (client) {
      try {
        await client.logout();
      } catch (error) {
        this.logger.warn?.("[bot] logout:", error.message);
      }
      try {
        await client.destroy();
      } catch (error) {
        this.logger.warn?.("[bot] destroy setelah logout:", error.message);
      }
    }
    // Hapus data sesi lokal supaya pairing berikutnya benar-benar baru.
    try {
      const sessionPath = path.join(config.sessionDir, `session-${config.sessionName}`);
      if (fs.existsSync(sessionPath)) fs.rmSync(sessionPath, { recursive: true, force: true });
    } catch (error) {
      this.logger.warn?.("[bot] hapus sesi lokal:", error.message);
    }
    this.state = WHATSAPP_STATES.DISCONNECTED;
    this.qrDataUrl = "";
    this.qrRaw = "";
    this.phoneNumber = "";
    this.pushName = "";
    this.connectedAt = "";
    this.lastError = "";
    this.stopSummaryScheduler();
    this.emitEvent("disconnected", { reason: "logout" });
    return this.status();
  }

  async resetSession() {
    this.lifecycleId += 1;
    this.resetMessageQueues();
    this.resetSendQueue();
    this.cancelReconnect();
    this.reconnectEnabled = false;
    this.reconnectAttempts = 0;
    if (this.readinessTimer) {
      clearTimeout(this.readinessTimer);
      this.readinessTimer = null;
    }
    this.starting = false;
    this.stopSummaryScheduler();

    const client = this.client;
    if (client) {
      try {
        await client.destroy();
      } catch (error) {
        this.state = WHATSAPP_STATES.FAILED;
        this.lastError = `Browser WhatsApp gagal dihentikan; sesi lama tidak dihapus: ${error.message}`;
        this.logger.error?.("[bot]", this.lastError);
        this.emitEvent("session_reset_failed", { error: this.lastError });
        throw new Error(this.lastError);
      }
    }
    this.client = null;
    this.qrDataUrl = "";
    this.qrRaw = "";
    this.phoneNumber = "";
    this.pushName = "";
    this.connectedAt = "";
    this.state = WHATSAPP_STATES.DISCONNECTED;

    const sessionPath = path.join(config.sessionDir, `session-${config.sessionName}`);
    try {
      if (processUsesChromiumProfile(sessionPath)) {
        throw new Error("Profil Chromium masih digunakan oleh proses lain.");
      }
      fs.rmSync(sessionPath, { recursive: true, force: true });
    } catch (error) {
      this.state = WHATSAPP_STATES.FAILED;
      this.lastError = `Sesi WhatsApp lama gagal dihapus: ${error.message}`;
      this.logger.error?.("[bot]", this.lastError);
      this.emitEvent("session_reset_failed", { error: this.lastError });
      throw new Error(this.lastError);
    }

    this.lastError = "";
    this.emitEvent("session_cleared");
    return this.start();
  }

  /* ---------------- messaging ---------------- */

  resetMessageQueues() {
    this.messageQueues.clear();
  }

  resetSendQueue() {
    this.sendQueueVersion += 1;
    this.sendQueue = Promise.resolve();
  }

  async waitForReady() {
    const deadline = Date.now() + this.sendReadyTimeoutMs;
    while (Date.now() < deadline) {
      if (this.client && this.state === WHATSAPP_STATES.READY) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (this.client && this.state === WHATSAPP_STATES.READY) return;
    throw new Error(`WhatsApp belum siap setelah ${this.sendReadyTimeoutMs} ms`);
  }

  rememberAllowedGroups(settings) {
    const ids = Array.isArray(settings?.allowedGroupIds) ? settings.allowedGroupIds : [];
    this.allowedGroupIds = new Set(
      ids.map((id) => String(id || "").trim()).filter((id) => id.endsWith("@g.us")),
    );
    this.allowedGroupIdsUpdatedAt = Date.now();
  }

  async isAllowedGroup(chatId) {
    if (!String(chatId || "").endsWith("@g.us")) return true;
    if (Date.now() - this.allowedGroupIdsUpdatedAt > 5000) {
      this.rememberAllowedGroups(await this.store.getSettings());
    }
    return this.allowedGroupIds.has(chatId);
  }

  async queueWhatsAppAction(chatId, action) {
    const targetChatId = String(chatId || "").trim();
    if (!(await this.isAllowedGroup(targetChatId))) {
      throw new Error("Grup WhatsApp tujuan belum diizinkan pada halaman Grup Bot.");
    }
    await this.waitForReady();
    const queueVersion = this.sendQueueVersion;
    const send = async () => {
      const client = this.client;
      if (!client || this.state !== WHATSAPP_STATES.READY || queueVersion !== this.sendQueueVersion) {
        throw new Error("WhatsApp belum siap / belum terhubung");
      }
      const randomValue = Number(this.random());
      const boundedRandom = Number.isFinite(randomValue) ? Math.min(1, Math.max(0, randomValue)) : 0;
      const delayRange = MAX_SEND_DELAY_MS - MIN_SEND_DELAY_MS + 1;
      const waitMs = MIN_SEND_DELAY_MS + Math.min(delayRange - 1, Math.floor(boundedRandom * delayRange));
      await this.sleep(waitMs);
      if (client !== this.client || this.state !== WHATSAPP_STATES.READY || queueVersion !== this.sendQueueVersion) {
        throw new Error("Koneksi WhatsApp berubah sebelum pesan dikirim");
      }
      let timeout;
      try {
        await Promise.race([
          action(client, targetChatId),
          new Promise((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error(`Pengiriman WhatsApp tidak selesai dalam ${this.sendTimeoutMs} ms`)),
              this.sendTimeoutMs,
            );
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
      return { ok: true };
    };

    const queuedSend = this.sendQueue.then(send);
    this.sendQueue = queuedSend.catch((error) => {
      this.logger.warn?.("[bot] pengiriman dalam antrean gagal:", error.message);
    });
    return queuedSend;
  }

  async sendMessage(chatId, text, options = {}) {
    return this.queueWhatsAppAction(chatId, (client, targetChatId) =>
      client.sendMessage(targetChatId, text, options));
  }

  async sendReaction(chatId, message, reaction) {
    return this.queueWhatsAppAction(chatId, () => message.react(reaction));
  }

  async listContacts() {
    const client = this.client;
    if (!client || this.state !== WHATSAPP_STATES.READY) {
      throw new Error("WhatsApp harus terhubung untuk memuat daftar kontak.");
    }
    const contacts = await client.getContacts();
    if (client !== this.client || this.state !== WHATSAPP_STATES.READY) {
      throw new Error("Koneksi WhatsApp berubah saat daftar kontak dimuat.");
    }
    return contacts
      .filter((contact) => contact.isMyContact && !contact.isGroup && !contact.isMe && contact.id?._serialized?.endsWith("@c.us"))
      .map((contact) => ({
        id: contact.id._serialized,
        name: String(contact.name || contact.pushname || contact.number || ""),
        number: String(contact.number || contact.id.user || ""),
      }))
      .sort((left, right) => left.name.localeCompare(right.name, "id"));
  }

  async sendDocument(chatId, { base64, filename, mimetype, caption = "" }) {
    const whatsappWeb = await this.loadWhatsAppModule();
    if (!whatsappWeb?.MessageMedia) throw new Error("whatsapp-web.js tidak tersedia untuk mengirim dokumen.");
    const media = new whatsappWeb.MessageMedia(mimetype, base64, filename);
    return this.sendMessage(chatId, media, { caption, sendMediaAsDocument: true });
  }

  async listGroups() {
    const client = this.client;
    if (!client || this.state !== WHATSAPP_STATES.READY) {
      throw new Error("WhatsApp harus terhubung untuk memuat daftar grup.");
    }
    const chats = await client.getChats();
    if (client !== this.client || this.state !== WHATSAPP_STATES.READY) {
      throw new Error("Koneksi WhatsApp berubah saat daftar grup dimuat.");
    }
    return chats
      .filter((chat) => chat.isGroup && chat.id?._serialized && chat.name)
      .map((chat) => ({ id: chat.id._serialized, name: String(chat.name) }))
      .sort((left, right) => left.name.localeCompare(right.name, "id"));
  }

  isDuplicate(messageId) {
    if (!messageId) return false;
    const seen = this.processedMessageIds.get(messageId);
    if (!seen) return false;
    const maxAge = 24 * 60 * 60 * 1000;
    if (Date.now() - seen > maxAge) {
      this.processedMessageIds.delete(messageId);
      return false;
    }
    return true;
  }

  async resolveSender(message) {
    const chatId = String(message.from || "");
    const isGroup = message.isGroup === true || chatId.endsWith("@g.us");
    const participant = isGroup
      ? message.author || ""
      : message.from || message.author || "";
    const participantPhone = participant.replace(/@.*$/, "");
    let chat = null;

    if (isGroup && typeof message.getChat === "function") {
      try {
        chat = await message.getChat();
      } catch (error) {
        this.logger.warn?.("[bot] metadata grup tidak tersedia:", error.message);
      }

    }

    let name = "";
    if (isGroup && participant) {
      try {
        const found = (chat?.participants || []).find(
          (item) => (item.id?._serialized || "") === participant,
        );
        name = firstWhatsAppName(
          found?.contact?.pushname,
          found?.contact?.name,
          found?.name,
          found?.contact?.shortName,
        );
      } catch (error) {
        this.logger.warn?.("[bot] nama anggota grup tidak tersedia:", error.message);
      }
    }

    if (!name && typeof message.getContact === "function") {
      try {
        const contact = await message.getContact();
        name = firstWhatsAppName(contact?.pushname, contact?.name, contact?.shortName);
      } catch (error) {
        this.logger.warn?.("[bot] nama kontak WhatsApp tidak tersedia:", error.message);
      }
    }

    return {
      name: name || (isGroup ? "Anggota grup" : "Pengguna WhatsApp"),
      phone: participantPhone,
      groupName: isGroup
        ? firstWhatsAppName(chat?.name, chat?.groupMetadata?.subject) || "Grup WhatsApp"
        : "Chat pribadi",
    };
  }

  async tokenSenderId(message) {
    const author = String(message.author || "");
    if (/^\d+@c\.us$/.test(author)) return author;
    if (!/^\d+@lid$/.test(author)) return "";
    if (typeof this.client?.getContactLidAndPhone === "function") {
      try {
        const mappings = await this.client.getContactLidAndPhone([author]);
        const mapping = mappings.find((item) => item?.lid === author);
        if (/^\d+@c\.us$/.test(mapping?.pn || "")) return mapping.pn;
      } catch (error) {
        this.logger.warn?.("[bot] pemetaan LID pengirim gagal:", error.message);
      }
    }
    if (typeof message.getContact === "function") {
      try {
        const contact = await message.getContact();
        const contactId = String(contact?.id?._serialized || "");
        if (/^\d+@c\.us$/.test(contactId)) return contactId;
      } catch (error) {
        this.logger.warn?.("[bot] kontak pengirim tidak tersedia:", error.message);
      }
    }
    this.logger.warn?.("[bot] identitas LID pengirim tidak dapat diverifikasi oleh WhatsApp.");
    return "";
  }

  async enrichTicketNames() {
    const client = this.client;
    if (
      !client ||
      this.state !== WHATSAPP_STATES.READY ||
      typeof client.getChatById !== "function" ||
      typeof client.getContactById !== "function"
    ) {
      return;
    }

    const tickets = await this.store.listTickets();
    const chatCache = new Map();
    const contactCache = new Map();

    for (const ticket of tickets) {
      if (this.ticketHistoryPause) return;
      if (client !== this.client || this.state !== WHATSAPP_STATES.READY) return;
      const patch = {};
      const groupId = String(ticket.group_id || "");
      const contactPhone = String(ticket.reporter_phone || "").trim();

      if (groupId.endsWith("@g.us") && needsWhatsAppNameRefresh(ticket.group_name)) {
        if (!chatCache.has(groupId)) {
          chatCache.set(
            groupId,
            client.getChatById(groupId).catch((error) => {
              this.logger.warn?.(`[bot] nama grup ticket ${ticket.ticket_id} gagal dibaca:`, error.message);
              return null;
            }),
          );
        }
        const chat = await chatCache.get(groupId);
        const groupName = firstWhatsAppName(chat?.name, chat?.groupMetadata?.subject);
        if (groupName) patch.group_name = groupName;
      }

      if (contactPhone && needsWhatsAppNameRefresh(ticket.reporter)) {
        const contactId = contactPhone.includes("@") ? contactPhone : `${contactPhone}@c.us`;
        if (!contactCache.has(contactId)) {
          contactCache.set(
            contactId,
            client.getContactById(contactId).catch((error) => {
              this.logger.warn?.(`[bot] nama pelapor ticket ${ticket.ticket_id} gagal dibaca:`, error.message);
              return null;
            }),
          );
        }
        const contact = await contactCache.get(contactId);
        const reporter = firstWhatsAppName(contact?.pushname, contact?.name, contact?.shortName);
        if (reporter) patch.reporter = reporter;
      }

      if (Object.keys(patch).length) {
        try {
          const updated = await this.store.updateTicket(ticket.ticket_id, patch);
          if (!updated) {
            this.logger.warn?.(`[bot] ticket ${ticket.ticket_id} gagal diperbarui dengan nama WhatsApp.`);
          }
        } catch (error) {
          this.logger.warn?.(`[bot] nama ticket ${ticket.ticket_id} gagal disimpan:`, error.message);
        }
      }
    }
  }

  async attachPhotoToRecentTicket(message, chatId, settings) {
    const sender = await this.resolveSender(message);
    if (!sender.phone) return;

    const now = Date.now();
    const timezone = config.timezone || BOT_CONFIG.TIMEZONE;
    const tickets = await this.store.listTickets();
    const recentTargets = tickets.flatMap((ticket) => {
      const ticketAge = ticketAgeMs(ticket, now, timezone);
      const ticketMatches =
        ticket.group_id === chatId &&
        ticket.reporter_phone === sender.phone &&
        Number.isFinite(ticketAge) &&
        ticketAge >= 0 &&
        ticketAge <= RECENT_TICKET_PHOTO_WINDOW_MS;
      const targets = ticketMatches ? [{ ticket, ageMs: ticketAge, update: null }] : [];
      for (const update of Array.isArray(ticket.progress_updates) ? ticket.progress_updates : []) {
        const ageMs = ticketAgeMs({ created_at: update.created_at }, now, timezone);
        if (
          update.group_id === chatId &&
          update.author_phone === sender.phone &&
          Number.isFinite(ageMs) &&
          ageMs >= 0 &&
          ageMs <= RECENT_TICKET_PHOTO_WINDOW_MS
        ) {
          targets.push({ ticket, ageMs, update });
        }
      }
      return targets;
    }).sort((left, right) => {
      const ageDifference = left.ageMs - right.ageMs;
      // Ticket timestamps may only have second precision when PocketBase omits `created`.
      if (Math.abs(ageDifference) < 1000 && Boolean(left.update) !== Boolean(right.update)) {
        return left.update ? -1 : 1;
      }
      return ageDifference;
    });
    const recentTarget = recentTargets[0];
    if (!recentTarget) return;
    const { ticket: recentTicket, update: recentUpdate } = recentTarget;

    const messageId = message.id?._serialized || message.id?.id || "";
    if (this.isDuplicate(messageId)) return;
    if (messageId) this.processedMessageIds.set(messageId, Date.now());

    const ctx = {
      chatId,
      groupId: chatId,
      sender: sender.name,
      phone: sender.phone,
      groupName: sender.groupName,
      messageId,
      timezone: config.timezone || BOT_CONFIG.TIMEZONE,
    };

    const photoCount = Array.isArray(recentTicket.photos)
      ? recentTicket.photos.length
      : (recentTicket.photo ? 1 : 0);
    if (photoCount >= BOT_CONFIG.MAX_TICKET_PHOTOS) {
      await this.safeReply(
        chatId,
        `Ticket ${recentTicket.ticket_id} sudah mencapai batas ${BOT_CONFIG.MAX_TICKET_PHOTOS} foto dokumentasi.`,
        settings,
        ctx,
      );
      return;
    }

    let downloaded;
    try {
      downloaded = await downloadPhotoAttachment(message, { allowVideo: true });
    } catch (error) {
      this.logger.warn?.("[bot] unduh foto ticket gagal:", error.message);
      await this.safeReply(chatId, "❌ Foto gagal diunduh. Silakan kirim ulang.", settings, ctx);
      return;
    }
    if (downloaded.error) {
      await this.safeReply(chatId, `❌ ${downloaded.error}`, settings, ctx);
      return;
    }

    let updated;
    try {
      updated = recentUpdate
        ? await this.store.attachPhotoToTicketUpdate(recentTicket.ticket_id, recentUpdate.id, downloaded.photo)
        : await this.store.attachPhotoToTicket(recentTicket.ticket_id, downloaded.photo);
    } catch (error) {
      this.logger.warn?.(`[bot] foto untuk ticket ${recentTicket.ticket_id} gagal disimpan:`, error.message);
      await this.safeReply(chatId, "❌ Foto gagal disimpan ke ticket. Silakan kirim ulang.", settings, ctx);
      return;
    }
    if (!updated) {
      await this.safeReply(chatId, "❌ Foto gagal disimpan ke ticket. Silakan kirim ulang.", settings, ctx);
      return;
    }

    try {
      await this.store.appendLog({
        timestamp: new Date().toISOString(),
        sender: ctx.sender,
        group_id: ctx.groupId,
        command: recentUpdate ? "#update-foto" : "#foto",
        detail: recentUpdate ? "Foto dilampirkan ke laporan progress" : "Foto dilampirkan ke ticket",
        ticket_id: recentTicket.ticket_id,
        status: recentTicket.status || "",
        pic: recentTicket.pic || "",
        message_id: messageId,
      });
    } catch (error) {
      this.logger.warn?.(`[bot] log foto ticket ${recentTicket.ticket_id} gagal disimpan:`, error.message);
    }

    await this.safeReply(
      chatId,
      recentUpdate
        ? `✅ Foto berhasil disimpan ke laporan progress ticket *${recentTicket.ticket_id}*.`
        : `✅ Foto berhasil disimpan ke ticket *${recentTicket.ticket_id}*.`,
      settings,
      ctx,
    );
  }

  handleMessage(message) {
    const chatId = String(message?.from || "");
    const previous = this.messageQueues.get(chatId) || Promise.resolve();
    const pause = this.ticketHistoryPause;
    const current = previous.catch(() => {}).then(async () => {
      if (pause) await pause;
      return this.processMessage(message);
    });
    this.messageQueues.set(chatId, current);
    const cleanup = () => {
      if (this.messageQueues.get(chatId) === current) this.messageQueues.delete(chatId);
    };
    current.then(cleanup, cleanup);
    return current;
  }

  async pauseForTicketHistory() {
    if (this.ticketHistoryPause) throw new Error("Pemulihan ticket sudah berlangsung.");
    const pending = [...this.messageQueues.values()];
    if (this.ticketNamesRefresh) pending.push(this.ticketNamesRefresh);
    this.ticketHistoryPause = new Promise((resolve) => { this.ticketHistoryResume = resolve; });
    let timeout;
    try {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Antrean bot belum selesai; pemulihan dibatalkan.")), 60_000);
        }),
      ]);
      const deadline = Date.now() + 60_000;
      while (this.scheduleTickInFlight) {
        if (Date.now() >= deadline) throw new Error("Pemrosesan jadwal belum selesai; pemulihan dibatalkan.");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } catch (error) {
      this.resumeAfterTicketHistory();
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  resumeAfterTicketHistory() {
    const resume = this.ticketHistoryResume;
    this.ticketHistoryPause = null;
    this.ticketHistoryResume = null;
    resume?.();
  }

  queueTicketCreation(chatId, action) {
    const previous = this.ticketCreationQueues.get(chatId) || Promise.resolve();
    const current = previous.catch(() => {}).then(action);
    this.ticketCreationQueues.set(chatId, current);
    const cleanup = () => {
      if (this.ticketCreationQueues.get(chatId) === current) this.ticketCreationQueues.delete(chatId);
    };
    current.then(cleanup, cleanup);
    return current;
  }

  async processMessage(message) {
    if (!message || message.fromMe) return;

    const settings = await this.store.getSettings();
    this.rememberAllowedGroups(settings);
    const chatId = String(message.from || "");
    const isGroup = chatId.endsWith("@g.us");
    if (isGroup && !this.allowedGroupIds.has(chatId)) return;
    if (isGroup) this.lastKnownGroupId = chatId;
    if (settings.enabled === false) return;

    const rawBody = String(message.body || message.caption || "");
    const body = rawBody.trim();

    const sourceGroup = String(settings.tokenSourceGroupId || "");
    const saveGroup = String(settings.tokenSaveGroupId || "");
    const isTokenSource = isGroup && (!sourceGroup || chatId === sourceGroup);
    const allowedSenders = Array.isArray(settings.allowedTokenSenderIds) ? settings.allowedTokenSenderIds : [];
    const tokenSenderId = isTokenSource && allowedSenders.length ? await this.tokenSenderId(message) : "";
    const isTokenSender = Boolean(tokenSenderId && allowedSenders.includes(tokenSenderId));
    if (sourceGroup && chatId === sourceGroup && saveGroup && isTokenSender) {
      const messageId = message.id?._serialized || message.id?.id || "";
      const previousForward = messageId && this.forwardedTokenMessageIds.get(messageId);
      if (!previousForward || Date.now() - previousForward > 24 * 60 * 60 * 1000) {
        try {
          if (saveGroup === chatId) throw new Error("Grup sumber dan grup Save harus berbeda.");
          await this.queueWhatsAppAction(saveGroup, async (client, targetChatId) => {
            await prepareWhatsAppForward(client);
            await message.forward(targetChatId);
          });
          if (messageId) {
            const now = Date.now();
            for (const [id, timestamp] of this.forwardedTokenMessageIds) {
              if (now - timestamp > 24 * 60 * 60 * 1000) this.forwardedTokenMessageIds.delete(id);
            }
            this.forwardedTokenMessageIds.set(messageId, now);
          }
        } catch (error) {
          this.logger.error?.("[bot] penerusan pesan token ke grup Save gagal:", error.message);
          await this.safeReply(chatId, "❌ Pesan gagal diteruskan ke grup Save. Hubungi admin untuk memeriksa koneksi dan pengaturan grup.", settings);
        }
      }
    }

    if (!body && !message.hasMedia) return;
    this.lastMessageAt = new Date().toISOString();
    this.receivedCount += 1;

    if (!body) {
      await this.attachPhotoToRecentTicket(message, chatId, settings);
      return;
    }

    const parsed = parseMessage(body, settings.prefix || "#");
    const commandInfo = parsed.ok ? resolveCommand(parsed.rawCommand) : { command: "", def: null };
    let tokenPurchase = null;
    if (!commandInfo?.def && body.startsWith("#") && isTokenSource && isTokenSender) {
      try {
        tokenPurchase = parseTokenPurchaseMessage(body, await this.store.listTokenRoomNames());
      } catch (error) {
        this.logger.error?.("[bot] database room token gagal dimuat:", error.message);
        await this.safeReply(chatId, "❌ Database room tidak tersedia. Pesan token belum dapat diperiksa.", settings);
        return;
      }
      if (!tokenPurchase) {
        this.logger.warn?.("[bot] pesan token tidak cocok dengan nama Database Room/Electricity atau format yang diwajibkan.");
        return;
      }
    }
    if (!commandInfo?.def && isGroup && !tokenPurchase && parseTokenPurchaseMessage(body)) return;
    const isGuestTicket = !isGroup && commandInfo?.command === "ticket";
    const isGuestTicketPhoto = !isGroup && message.hasMedia && !parsed.ok;
    if (tokenPurchase) {
      if (!isTokenSender) {
        this.logger.warn?.("[bot] pembelian token ditolak: grup atau pengirim tidak diizinkan.");
        return;
      }
    }
    if (settings.groupOnly !== false && !isGroup && !isGuestTicket && !isGuestTicketPhoto) return;

    if (!parsed.ok && !tokenPurchase) {
      if (message.hasMedia) {
        await this.attachPhotoToRecentTicket(message, chatId, settings);
        return;
      }
      await this.maybeAutoReply(chatId, settings);
      return;
    }

    const { command, def } = commandInfo;
    if (!def) {
      if (tokenPurchase) {
        const messageId = message.id?._serialized || message.id?.id || "";
        if (this.isDuplicate(messageId)) return;
        if (messageId) this.processedMessageIds.set(messageId, Date.now());
        const sender = await this.resolveSender(message);
        const ctx = {
          chatId,
          groupId: chatId,
          sender: sender.name,
          phone: tokenSenderId.slice(0, -"@c.us".length),
          groupName: sender.groupName,
          messageId,
        };
        if (tokenPurchase.error) {
          await this.safeReply(
            chatId,
            `❌ ${tokenPurchase.error}\nFormat: #<nama ruangan> <nominal> <keperluan>\nContoh: #Kamar 203 20k isi token AC`,
            settings,
            ctx,
          );
          return;
        }

        let photo = null;
        if (message.hasMedia) {
          try {
            const downloaded = await downloadPhotoAttachment(message);
            if (downloaded.error) {
              await this.safeReply(chatId, `❌ ${downloaded.error}`, settings, ctx);
              return;
            }
            photo = downloaded.photo;
          } catch (error) {
            this.logger.warn?.("[bot] unduh foto bukti token gagal:", error.message);
            await this.safeReply(
              chatId,
              "❌ Foto bukti gagal diunduh. Silakan kirim ulang perintah beserta fotonya.",
              settings,
              ctx,
            );
            return;
          }
        }

        const createdAt = new Date().toISOString();
        let result;
        try {
          result = await this.store.createTokenPurchase({
            ...tokenPurchase,
            sender: sender.name,
            sender_phone: ctx.phone,
            group_id: isGroup ? chatId : "",
            group_name: isGroup ? sender.groupName : "",
            message_id: messageId,
            created_at: createdAt,
            photo,
          });
        } catch (error) {
          this.logger.error?.("[bot] pembelian token gagal disimpan:", error.message);
          await this.safeReply(
            chatId,
            "❌ Pembelian token belum tercatat karena penyimpanan gagal. Silakan coba kembali.",
            settings,
            ctx,
          );
          return;
        }

        const purchase = result?.purchase;
        if (!purchase) {
          await this.safeReply(
            chatId,
            "❌ Pembelian token belum tercatat karena penyimpanan tidak tersedia.",
            settings,
            ctx,
          );
          return;
        }

        let reacted = false;
        try {
          await this.sendReaction(chatId, message, result.created === false ? "🔁" : "✅");
          reacted = true;
        } catch (error) {
          this.logger.warn?.("[bot] reaksi pembelian token gagal, memakai balasan teks:", error.message);
        }
        if (!reacted) {
          await this.safeReply(
            chatId,
            result.created === false
              ? `ℹ️ Pembelian token ini sudah pernah tercatat.\nRuangan: ${tokenPurchase.room_name}\nNominal: ${formatTokenAmount(tokenPurchase.amount)}`
              : `✅ Pembelian token tercatat.\nRuangan: ${tokenPurchase.room_name}\nNominal: ${formatTokenAmount(tokenPurchase.amount)}\nKeperluan: ${tokenPurchase.purpose}${photo ? "\nBukti foto: tersimpan." : ""}`,
            settings,
            ctx,
          );
        }
        await this.store.appendLog({
          timestamp: createdAt,
          sender: ctx.sender,
          group_id: ctx.groupId,
          command: "#token",
          detail: `${tokenPurchase.room_name} | ${formatTokenAmount(tokenPurchase.amount)} | ${tokenPurchase.purpose}`,
          status: result.created === false ? "DUPLIKAT" : "TERCATAT",
          message_id: messageId,
        });
        this.emitEvent("token_purchase", { amount: tokenPurchase.amount });
        return;
      }
      await this.safeReply(chatId, `Perintah "${parsed.rawCommand}" tidak dikenal.\n\n${helpTextShort()}`, settings);
      return;
    }

    const hasQuotedMessage = Boolean(message.hasQuotedMsg);
    let replyTicketId = "";
    if (
      TICKET_REFERENCE_COMMANDS.has(command) &&
      hasQuotedMessage &&
      !/^tkt\d+(?:\s|$)/i.test(parsed.content)
    ) {
      try {
        const quotedMessage = await message.getQuotedMessage?.();
        replyTicketId = quotedTicketId(quotedMessage);
      } catch (error) {
        this.logger.warn?.("[bot] gagal membaca pesan ticket yang dibalas:", error.message);
      }
    }

    const messageId = message.id?._serialized || message.id?.id || "";
    if (this.isDuplicate(messageId)) return;
    if (messageId) this.processedMessageIds.set(messageId, Date.now());

    let photo = null;
    let updatePhotos = [];
    const hasTicketReference =
      Boolean(replyTicketId) || /^tkt\d+(?:\s|$)/i.test(parsed.content);
    if (
      (TICKET_CREATION_COMMANDS.has(command) || TICKET_UPDATE_COMMANDS.has(command)) &&
      (parsed.content.trim() || (command === "done" && hasTicketReference)) &&
      message.hasMedia
    ) {
      try {
        const downloaded = await downloadPhotoAttachment(message, { allowVideo: true });
        if (downloaded.error) {
          await this.safeReply(chatId, `❌ ${downloaded.error}`, settings);
          return;
        }
        photo = downloaded.photo;
        if (TICKET_UPDATE_COMMANDS.has(command)) updatePhotos = [photo];
      } catch (error) {
        this.logger.warn?.("[bot] foto ticket gagal diunduh:", error.message);
        await this.safeReply(chatId, "❌ Foto ticket gagal diunduh. Silakan kirim ulang perintah beserta fotonya.", settings);
        return;
      }
    }

    const sender = await this.resolveSender(message);
    let sourceSenderId = isGroup ? String(message.author || "") : chatId;
    if (TICKET_CREATION_COMMANDS.has(command) && /^\d+@lid$/.test(sourceSenderId)) {
      sourceSenderId = await this.tokenSenderId({ author: sourceSenderId }) || sourceSenderId;
    }
    const ctx = {
      chatId,
      groupId: chatId,
      sender: sender.name,
      phone: sender.phone,
      groupName: sender.groupName,
      messageId,
      sourceSenderId,
      sourceMessage: rawBody,
      timezone: config.timezone || BOT_CONFIG.TIMEZONE,
      photo,
      photos: updatePhotos,
      replyTicketId,
      hasQuotedMessage,
    };

    let outcome = { replyText: "", result: { ok: false } };
    try {
      const dispatch = () => {
        if (TICKET_CREATION_COMMANDS.has(command) && !sourceSenderId) {
          throw new Error("Identitas pengirim tidak tersedia untuk memeriksa duplikasi ticket.");
        }
        return dispatchCommand(ctx, command, def, parsed.content, this.store);
      };
      outcome = TICKET_CREATION_COMMANDS.has(command)
        ? await this.queueTicketCreation(chatId, dispatch)
        : await dispatch();
    } catch (error) {
      if (messageId && TICKET_CREATION_COMMANDS.has(command)) this.processedMessageIds.delete(messageId);
      this.logger.error?.("[bot] dispatch gagal:", error.message);
      outcome = {
        replyText: `❌ Terjadi kesalahan saat memproses perintah: ${error.message}`,
        result: { ok: false },
      };
    }

    const recorded = Boolean(outcome.result?.ok) && !outcome.result?.duplicate &&
      (RECORDING_COMMANDS.has(command) || outcome.result?.recorded === true);
    const createdTicket = recorded && TICKET_CREATION_COMMANDS.has(command) && outcome.result.ticketId;
    let replyText = outcome.replyText;
    if (recorded) {
      try {
        await this.sendReaction(chatId, message, "✅");
        replyText = createdTicket ? outcome.result.ticketId : "";
      } catch (error) {
        this.logger.warn?.("[bot] reaksi gagal, memakai balasan teks:", error.message);
        if (createdTicket) replyText = outcome.result.ticketId;
      }
    }
    await this.safeReply(chatId, replyText, createdTicket ? { ...settings, mentionSender: false } : settings, ctx);

    if (
      TICKET_CREATION_COMMANDS.has(command) &&
      outcome.result?.ok &&
      outcome.result?.ticketAnnouncement
    ) {
      await this.announceNewTicket(outcome.result.ticketAnnouncement);
    }

    await this.store.appendLog({
      timestamp: new Date().toISOString(),
      sender: ctx.sender,
      group_id: ctx.groupId,
      command: `${parsed.prefix}${command}`,
      detail: parsed.content,
      ticket_id: outcome.result?.ticketId || "",
      status: outcome.result?.status || "",
      pic: outcome.result?.pic || "",
      message_id: messageId,
    });

    this.emitEvent("ticket", { command, ticketId: outcome.result?.ticketId || null });
  }

  /** Balasan otomatis untuk pesan yang bukan perintah (kalau diaktifkan). */
  async maybeAutoReply(chatId, settings) {
    if (settings.autoReplyEnabled === false) return;
    const text = String(settings.autoReplyText || "").trim();
    if (!text) return;
    try {
      await this.sendMessage(chatId, text);
    } catch (error) {
      this.logger.warn?.("[bot] auto reply gagal:", error.message);
    }
  }

  async announceNewTicket(ticket) {
    try {
      const settings = await this.store.getSettings?.();
      this.setGoogleNestIp(settings?.googleNestIp ?? config.googleNestIp);
      await this.speakerNotifier.announce(ticket);
    } catch (error) {
      this.logger.error?.("[google-nest] pengumuman tiket gagal:", error.message);
    }
  }

  setGoogleNestIp(ip) {
    this.speakerNotifier.setIp?.(ip);
  }

  /**
   * Kirim ringkasan harian ke grup engineering.
   *
   * Dijadwalkan dengan pemeriksaan ringan tiap 5 menit - cukup untuk
   * presisi menit tanpa harus menyetel timer yang tepat sasaran.
   */
  startSummaryScheduler() {
    this.stopSummaryScheduler();
    this.summaryTimer = setInterval(() => {
      this.sendDailySummaryIfDue().catch((error) => {
        this.logger.warn?.("[bot] ringkasan harian gagal:", error.message);
      });
    }, 5 * 60 * 1000);
    if (this.summaryTimer.unref) this.summaryTimer.unref();
  }

  stopSummaryScheduler() {
    if (this.summaryTimer) {
      clearInterval(this.summaryTimer);
      this.summaryTimer = null;
    }
  }

  async sendDailySummaryIfDue() {
    const settings = await this.store.getSettings();
    this.rememberAllowedGroups(settings);
    if (settings.dailySummaryEnabled === false) return;
    if (this.state !== WHATSAPP_STATES.READY) return;

    const target = String(settings.reportGroupId || "").trim() || this.lastKnownGroupId;
    if (!target) return;
    if (target.endsWith("@g.us") && !this.allowedGroupIds.has(target)) {
      this.logger.warn?.("[bot] ringkasan harian dilewati karena grup tujuan belum diizinkan:", target);
      return;
    }

    const now = new Date();
    const hour = Number(settings.dailySummaryHour ?? 18);
    const minute = Number(settings.dailySummaryMinute ?? 0);
    const local = nowInTimezone(now, config.timezone);
    if (local.hour !== hour || local.minute < minute) return;

    const today = `${local.year}-${local.month}-${local.day}`;
    if (this.lastSummaryDate === today) return;
    this.lastSummaryDate = today;

    const tickets = await this.store.listTickets();
    const text = summaryText(tickets, "Ringkasan Engineering Harian", config.timezone);
    await this.sendMessage(target, text);
    this.logger.log?.("[bot] ringkasan harian dikirim ke", target);
  }

  async processChecklistReminders(now = new Date()) {
    if (this.checklistTickInFlight || this.store?.available === false) return;
    if (typeof this.store?.listChecklistFilled !== "function") return;
    if (this.state !== WHATSAPP_STATES.READY) return;
    this.checklistTickInFlight = true;
    try {
      const settings = await this.store.getSettings({ strict: true });
      if (settings.checklistReminderEnabled === false) return;
      this.rememberAllowedGroups(settings);
      const legacyTarget = String(settings.reportGroupId || "").trim() || this.lastKnownGroupId;
      if (settings.checklistReminderGroupIds != null && !Array.isArray(settings.checklistReminderGroupIds)) {
        throw new Error("Pengaturan grup pengingat checklist tidak valid.");
      }
      const configuredTargets = Array.isArray(settings.checklistReminderGroupIds)
        ? settings.checklistReminderGroupIds : [legacyTarget];
      const targets = [...new Set(configuredTargets)].filter(
        (id) => typeof id === "string" && id.endsWith("@g.us") && this.allowedGroupIds.has(id),
      );
      if (!targets.length) return;

      const date = checklistDateKey(now, config.timezone);
      const shift = currentChecklistShift(now, config.timezone);
      const startHour = CHECKLIST_SHIFTS.find((item) => item.id === shift).startHour;
      const hoursIn = nowInTimezone(now, config.timezone).hour - startHour;
      const stage = hoursIn >= CHECKLIST_REPEAT_AFTER_HOURS ? "repeat" : "first";

      const markKey = `${date}:${shift}:${stage}`;
      const state = settings.checklistReminderState || {};
      if (typeof state !== "object" || Array.isArray(state) ||
          (state.sent != null && !Array.isArray(state.sent))) {
        throw new Error("Riwayat pengingat checklist tidak valid.");
      }
      let sent = state.date === date && Array.isArray(state.sent) ? state.sent : [];
      const remaining = targets.filter((target) =>
        !sent.includes(`${markKey}|${target}`) && !(target === legacyTarget && sent.includes(markKey)));
      if (!remaining.length) return;

      const due = checklistDueForms(date, shift);
      const filled = await this.store.listChecklistFilled(date, `W:${checklistWeekStart(date)}`);
      const pending = due.filter((form) => !filled.has(`${form.id}|${checklistSlot(form, date, shift)}`));
      const forms = stage === "first" ? due : pending;

      const failures = [];
      for (const target of remaining) {
        const claimed = [...sent, `${markKey}|${target}`];
        await this.store.saveSettings({ checklistReminderState: { date, sent: claimed } });
        if (!forms.length) {
          sent = claimed;
          continue;
        }
        try {
          await this.sendMessage(target, checklistReminderText({
            shift,
            forms,
            repeat: stage === "repeat",
            url: config.siteUrl,
          }));
          sent = claimed;
          this.logger.log?.(`[bot] pengingat checklist ${markKey} dikirim ke`, target);
        } catch (error) {
          await this.store.saveSettings({ checklistReminderState: { date, sent } });
          failures.push(`${target}: ${error.message}`);
        }
      }
      if (failures.length) throw new Error(`Pengingat checklist gagal dikirim ke ${failures.join("; ")}`);
    } finally {
      this.checklistTickInFlight = false;
    }
  }

  async processSchedules() {
    if (
      this.ticketHistoryPause ||
      this.scheduleTickInFlight ||
      this.store?.available === false ||
      typeof this.store?.listSchedules !== "function"
    ) return;
    this.scheduleTickInFlight = true;
    try {
      const now = new Date();
      const schedules = await this.store.listSchedules();
      for (const schedule of schedules) {
        if (!schedule.active) continue;
        let nextRun = new Date(schedule.next_run_at);
        const reminderAt = new Date(
          nextRun.getTime() - (Number(schedule.reminder_minutes) || 60) * 60 * 1000,
        );
        if (Number.isFinite(nextRun.getTime()) && nextRun > now && reminderAt <= now) {
          try {
            await this.ensureScheduleRun(schedule, nextRun);
          } catch (error) {
            this.logger.error?.(`[bot] persiapan pengingat jadwal ${schedule.id} gagal:`, error.message);
          }
        }
        let processed = 0;
        while (Number.isFinite(nextRun.getTime()) && nextRun <= now && processed < 100) {
          try {
            const result = await this.createScheduledTicket(schedule, nextRun);
            const followingRun = nextScheduleOccurrence(schedule, nextRun, config.timezone);
            await this.store.updateSchedule(schedule.id, {
              next_run_at: followingRun,
              last_run_at: nextRun.toISOString(),
              last_ticket_id: result.ticket_id || "",
            });
            schedule.next_run_at = followingRun;
            schedule.last_run_at = nextRun.toISOString();
            schedule.last_ticket_id = result.ticket_id || "";
            nextRun = new Date(followingRun);
            processed += 1;
          } catch (error) {
            this.logger.error?.(`[bot] eksekusi jadwal ${schedule.id} gagal:`, error.message);
            break;
          }
        }
        if (processed === 100 && nextRun <= now) {
          this.logger.error?.(`[bot] jadwal ${schedule.id} tertinggal lebih dari 100 eksekusi; akan dilanjutkan pada pemeriksaan berikutnya.`);
        }
      }

      await this.processScheduleCompletions(now).catch((error) => {
        this.logger.warn?.("[bot] pemeriksaan penyelesaian jadwal gagal:", error.message);
      });

      if (this.state !== WHATSAPP_STATES.READY || typeof this.store.listPendingScheduleReminders !== "function") return;
      const activeScheduleIds = new Set(schedules.filter((schedule) => schedule.active).map((schedule) => schedule.id));
      const pendingReminders = await this.store.listPendingScheduleReminders();
      for (const run of pendingReminders) {
        if (!activeScheduleIds.has(run.schedule_id)) continue;
        const scheduledAt = new Date(run.scheduled_for);
        const reminderAt = new Date(scheduledAt.getTime() - (Number(run.reminder_minutes) || 60) * 60 * 1000);
        if (!Number.isFinite(reminderAt.getTime()) || reminderAt > now) continue;
        if (!(await this.isAllowedGroup(run.group_id))) continue;
        const claim = await this.store.updateScheduleRun(run.id, {
          reminder_status: "SENDING",
          reminder_claimed_at: now.toISOString(),
          last_error: "",
        });
        try {
          const localTime = new Intl.DateTimeFormat("id-ID", {
            timeZone: config.timezone,
            dateStyle: "long",
            timeStyle: "short",
          }).format(scheduledAt);
          await this.sendMessage(
            run.group_id,
            `⏰ *Pengingat jadwal maintenance*\n` +
              `Jadwal: ${run.schedule_name}\n` +
              `Waktu: ${localTime} (${config.timezone})\n` +
              `Ticket: ${run.ticket_id || "dibuat otomatis saat jadwal dimulai"}\n` +
              `${run.description || ""}`,
          );
          await this.store.updateScheduleRun(claim.id, {
            reminder_status: "SENT",
            reminder_claimed_at: "",
            reminder_sent_at: new Date().toISOString(),
            last_error: "",
          });
        } catch (error) {
          await this.store.updateScheduleRun(claim.id, {
            reminder_status: "PENDING",
            reminder_claimed_at: "",
            last_error: error.message,
          });
          this.logger.warn?.(`[bot] pengingat jadwal ${run.schedule_id} gagal:`, error.message);
        }
      }
    } finally {
      this.scheduleTickInFlight = false;
    }
  }

  async processScheduleCompletions(now = new Date()) {
    if (typeof this.store.listOpenScheduleRuns !== "function") return;
    const runs = await this.store.listOpenScheduleRuns();
    for (const run of runs) {
      const ticket = await this.store.findTicket(run.ticket_id);
      if (!ticket) continue;
      const dueAt = run.due_at || scheduleDueAt(run.frequency, run.scheduled_for, config.timezone);
      const dueTime = new Date(dueAt).getTime();
      const closedStatus = ticket.status === "SELESAI" ? "DONE" : ticket.status === "DIBATALKAN" ? "CANCELLED" : "";
      if (closedStatus) {
        await this.store.updateScheduleRun(run.id, {
          due_at: dueAt,
          completion: closedStatus,
          completed_at: ticket.closed_at || now.toISOString(),
        });
        continue;
      }
      if (!Number.isFinite(dueTime) || now.getTime() <= dueTime) {
        if (run.completion !== "PENDING" || run.due_at !== dueAt) {
          await this.store.updateScheduleRun(run.id, { due_at: dueAt, completion: "PENDING" });
        }
        continue;
      }

      let current = run;
      if (run.completion !== "OVERDUE") {
        current = await this.store.updateScheduleRun(run.id, { due_at: dueAt, completion: "OVERDUE" });
      }
      const remindAt = dueTime + OVERDUE_REMINDER_DELAY_MS;
      // Pengingat ulang hanya sekali, dan dilewati bila jadwal sudah terlalu lama terlambat.
      if (current.overdue_notified_at || now.getTime() < remindAt) continue;
      if (this.state !== WHATSAPP_STATES.READY || !(await this.isAllowedGroup(run.group_id))) continue;
      const stale = now.getTime() - remindAt > 3 * 24 * 60 * 60 * 1000;
      const claim = await this.store.updateScheduleRun(run.id, { overdue_notified_at: now.toISOString() });
      if (stale) continue;
      try {
        const dueLabel = new Intl.DateTimeFormat("id-ID", {
          timeZone: config.timezone,
          dateStyle: "long",
          timeStyle: "short",
        }).format(new Date(dueTime));
        await this.sendMessage(
          run.group_id,
          `⚠️ *Jadwal belum selesai*\n` +
            `Jadwal: ${run.schedule_name}\n` +
            `Batas: ${dueLabel}\n` +
            `Ticket: ${ticket.ticket_id}\n` +
            `Selesaikan dengan: #done ${ticket.ticket_id} <catatan>`,
        );
      } catch (error) {
        await this.store.updateScheduleRun(claim.id, { overdue_notified_at: "", last_error: error.message });
        this.logger.warn?.(`[bot] pengingat terlambat jadwal ${run.schedule_id} gagal:`, error.message);
      }
    }
  }

  async createScheduledTicket(schedule, scheduledAt) {
    const runKey = `${schedule.id}:${scheduledAt.toISOString()}`;
    const run = await this.ensureScheduleRun(schedule, scheduledAt);
    if (run.status === "CREATED" && run.ticket_id) {
      return { ticket_id: run.ticket_id };
    }

    let ticket = await this.store.findTicketByScheduleRunId(runKey);
    let newlyCreated = false;
    if (!ticket) {
      const timestamp = nowLocal(config.timezone, scheduledAt);
      try {
        const ticketId = await this.store.nextTicketId("MAINTENANCE", scheduledAt, config.timezone);
        ticket = await this.store.createTicket({
          ticket_id: ticketId,
          type: "MAINTENANCE",
          status: "BARU",
          priority: "NORMAL",
          content: `${schedule.name}\n${schedule.description}`,
          reporter: "Bot Jadwal",
          reporter_phone: "",
          group_id: schedule.group_id,
          group_name: schedule.group_name,
          pic: "",
          created_at: timestamp,
          updated_at: timestamp,
          resolution: "",
          closed_at: "",
          updated_by: "Bot Jadwal",
          message_id: "",
          schedule_run_id: runKey,
        });
        if (!ticket) throw new Error("Ticket jadwal tidak dapat disimpan ke PocketBase.");
        newlyCreated = true;
      } catch (error) {
        await this.store.updateScheduleRun(run.id, {
          status: "FAILED",
          last_error: error.message,
        });
        throw error;
      }
    }

    await this.store.updateScheduleRun(run.id, {
      status: "CREATED",
      ticket_id: ticket.ticket_id,
      last_error: "",
    });
    this.logger.log?.(`[bot] ticket jadwal dibuat: ${ticket.ticket_id} (${schedule.name})`);
    if (newlyCreated) await this.announceNewTicket(ticket);
    return { ticket_id: ticket.ticket_id };
  }

  async ensureScheduleRun(schedule, scheduledAt) {
    const runKey = `${schedule.id}:${scheduledAt.toISOString()}`;
    const timestamp = new Date().toISOString();
    return this.store.ensureScheduleRun({
      run_key: runKey,
      schedule_id: schedule.id,
      schedule_name: schedule.name,
      description: schedule.description,
      frequency: schedule.frequency,
      group_id: schedule.group_id,
      group_name: schedule.group_name,
      scheduled_for: scheduledAt.toISOString(),
      reminder_minutes: Number(schedule.reminder_minutes) || 60,
      reminder_status: "PENDING",
      reminder_claimed_at: "",
      reminder_sent_at: "",
      ticket_id: "",
      status: "SCHEDULED",
      due_at: scheduleDueAt(schedule.frequency, scheduledAt, config.timezone),
      completion: "PENDING",
      completed_at: "",
      overdue_notified_at: "",
      last_error: "",
      created_at: timestamp,
      updated_at: timestamp,
    });
  }

  async safeReply(chatId, text, settings, ctx = null) {
    if (!text) return;
    let payload = text;
    if (settings.mentionSender !== false && ctx?.phone && ctx.groupId?.endsWith("@g.us")) {
      payload = `@${ctx.phone} ${text}`;
    }
    try {
      const options = ctx?.messageId ? { quotedMessageId: ctx.messageId } : {};
      await this.sendMessage(chatId, payload, options);
    } catch (error) {
      this.lastError = `Gagal mengirim balasan: ${error.message}`;
      this.logger.error?.("[bot]", this.lastError);
    }
  }

  /* ---------------- events ---------------- */

  emitEvent(type, payload = {}) {
    for (const listener of this.listeners) {
      try {
        listener({ type, payload, at: new Date().toISOString() });
      } catch (error) {
        this.logger.warn?.("[bot] listener gagal:", error.message);
      }
    }
  }

  onEvent(listener) {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((item) => item !== listener);
    };
  }
}

function helpTextShort() {
  return "Gunakan # atau / di awal perintah.\nContoh: #ticket <isi> atau /ticket <isi> (alias: #tiket)\nToken: #<nama ruangan> <nominal> <keperluan>, misalnya #Kamar 203 20k isi token AC.\nPerintah: #ticket / #maintenance / #report / #status / #update / #pic / #done / #batal / #list / #ringkasan\nMaterial: #material / #usematerial <ID> <jumlah> / #addmaterial <nama> <jumlah>";
}

export { WHATSAPP_STATES };
export default WhatsAppService;
