import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";
import { BOT_CONFIG, dispatchCommand, nowInTimezone, parseMessage, resolveCommand, summaryText } from "./commands.js";
import config from "./config.js";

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

/**
 * Pembungkus whatsapp-web.js.
 *
 * Mengelola siklus hidup sesi WhatsApp (start / stop / logout), memproses
 * pesan masuk menjadi ticket, dan membalas pesan grup.
 */
export class WhatsAppService {
  constructor({ store, logger = console }) {
    this.store = store;
    this.logger = logger;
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
    this.moduleLoadError = "";
    this.processedMessageIds = new Map();
    this.listeners = [];
    this.lastKnownGroupId = "";
    this.lastSummaryDate = "";
    this.summaryTimer = null;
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

  async start() {
    if (this.client) return this.status();
    if (this.starting) return this.status();
    this.starting = true;
    this.lastError = "";

    try {
      const whatsappWeb = await this.loadWhatsAppModule();
      if (!whatsappWeb) {
        this.starting = false;
        return this.status();
      }

      fs.mkdirSync(config.sessionDir, { recursive: true });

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

      const client = new whatsappWeb.LocalAuth({
        clientId: config.sessionName,
        dataPath: config.sessionDir,
        puppeteer: puppeteerOptions,
      });

      this.client = client;
      this.state = WHATSAPP_STATES.CONNECTING;

      client.on("qr", (qr) => {
        this.qrRaw = qr || "";
        this.qrDataUrl = "";
        this.state = WHATSAPP_STATES.AUTH_REQUIRED;
        if (this.qrRaw) {
          QRCode.toDataURL(this.qrRaw, { width: 320, margin: 1 })
            .then((url) => {
              this.qrDataUrl = url;
            })
            .catch(() => {});
        }
        this.logger.log?.("[bot] QR siap - pindai dari WhatsApp > Perangkat Tertaut");
      });

      client.on("authenticated", () => {
        this.state = WHATSAPP_STATES.AUTHENTICATED;
        this.logger.log?.("[bot] terautentikasi");
      });

      client.on("auth_failure", (message) => {
        this.state = WHATSAPP_STATES.FAILED;
        this.lastError = `Autentikasi gagal: ${message}`;
        this.logger.error?.("[bot]", this.lastError);
      });

      client.on("ready", () => {
        this.state = WHATSAPP_STATES.READY;
        this.connectedAt = new Date().toISOString();
        this.qrDataUrl = "";
        this.qrRaw = "";
        this.logger.log?.("[bot] WhatsApp siap terhubung");
        this.startSummaryScheduler();
        this.emitEvent("ready");
      });

      client.on("disconnected", (reason) => {
        this.state = WHATSAPP_STATES.DISCONNECTED;
        this.lastError = `Terputus: ${reason || "tidak diketahui"}`;
        this.logger.warn?.("[bot]", this.lastError);
        this.emitEvent("disconnected", { reason });
      });

      client.on("message", (message) => {
        this.handleMessage(message).catch((error) => {
          this.logger.error?.("[bot] handleMessage gagal:", error.message);
        });
      });

      await client.initialize();
      return this.status();
    } catch (error) {
      this.state = WHATSAPP_STATES.FAILED;
      this.lastError = error.message;
      this.client = null;
      this.logger.error?.("[bot] gagal start:", error.message);
      return this.status();
    } finally {
      this.starting = false;
    }
  }

  async stop() {
    const client = this.client;
    this.client = null;
    this.state = WHATSAPP_STATES.DISCONNECTED;
    this.qrDataUrl = "";
    this.qrRaw = "";
    this.stopSummaryScheduler();
    if (!client) return this.status();
    try {
      await client.destroy();
    } catch (error) {
      this.logger.warn?.("[bot] destroy:", error.message);
    }
    return this.status();
  }

  async logout() {
    const client = this.client;
    this.client = null;
    if (client) {
      try {
        await client.logout();
        await client.destroy();
      } catch (error) {
        this.logger.warn?.("[bot] logout:", error.message);
      }
    }
    // Hapus data sesi lokal supaya pairing berikutnya benar-benar baru.
    try {
      const sessionPath = path.join(config.sessionDir, config.sessionName);
      if (fs.existsSync(sessionPath)) fs.rmSync(sessionPath, { recursive: true, force: true });
    } catch (error) {
      this.logger.warn?.("[bot] hapus sesi lokal:", error.message);
    }
    this.state = WHATSAPP_STATES.DISCONNECTED;
    this.qrDataUrl = "";
    this.qrRaw = "";
    this.lastError = "";
    return this.status();
  }

  /* ---------------- messaging ---------------- */

  async sendMessage(chatId, text) {
    if (!this.client || this.state !== WHATSAPP_STATES.READY) {
      throw new Error("WhatsApp belum siap / belum terhubung");
    }
    await this.client.sendMessage(chatId, text);
    return { ok: true };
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
    const participant = message.author || "";
    const participantPhone = participant.replace(/@.*$/, "");

    if (message.isGroup && participant) {
      try {
        const chat = await message.getChat();
        const found = (chat.participants || []).find(
          (item) => (item.id?._serialized || "") === participant,
        );
        const name = found?.name || found?.contact?.pushname || found?.contact?.name;
        if (name) return { name, phone: participantPhone };
      } catch {
        // abaikan, lanjut fallback
      }
    }

    try {
      const contact = await message.getContact();
      const name = contact?.pushname || contact?.name;
      if (name) return { name, phone: participantPhone };
    } catch {
      // abaikan, lanjut fallback
    }

    return {
      name: participantPhone || participant || "Unknown",
      phone: participantPhone,
    };
  }

  async handleMessage(message) {
    if (!message || message.fromMe) return;

    const settings = await this.store.getSettings();
    if (settings.enabled === false) return;

    const body = String(message.body || "").trim();
    if (!body) return;

    this.lastMessageAt = new Date().toISOString();
    this.receivedCount += 1;

    const chatId = message.from || "";
    const isGroup = chatId.endsWith("@g.us");
    if (isGroup) this.lastKnownGroupId = chatId;
    if (settings.groupOnly !== false && !isGroup) return;

    const parsed = parseMessage(body, settings.prefix || "#");
    if (!parsed.ok) {
      await this.maybeAutoReply(chatId, settings);
      return;
    }

    const { command, def } = resolveCommand(parsed.rawCommand);
    if (!def) {
      await this.safeReply(chatId, `Perintah "${parsed.rawCommand}" tidak dikenal.\n\n${helpTextShort()}`, settings);
      return;
    }

    const messageId = message.id?._serialized || message.id?.id || "";
    if (this.isDuplicate(messageId)) return;
    if (messageId) this.processedMessageIds.set(messageId, Date.now());

    const sender = await this.resolveSender(message);
    const ctx = {
      chatId,
      groupId: chatId,
      sender: sender.name,
      phone: sender.phone,
      messageId,
      timezone: config.timezone || BOT_CONFIG.TIMEZONE,
    };

    let outcome = { replyText: "", result: { ok: false } };
    try {
      outcome = await dispatchCommand(ctx, command, def, parsed.content, this.store);
    } catch (error) {
      this.logger.error?.("[bot] dispatch gagal:", error.message);
      outcome = {
        replyText: `❌ Terjadi kesalahan saat memproses perintah: ${error.message}`,
        result: { ok: false },
      };
    }

    await this.safeReply(chatId, outcome.replyText, settings, ctx);

    await this.store.appendLog({
      timestamp: new Date().toISOString(),
      sender: ctx.sender,
      group_id: ctx.groupId,
      command: `#${command}`,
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
    if (settings.dailySummaryEnabled === false) return;
    if (this.state !== WHATSAPP_STATES.READY) return;

    const target = String(settings.reportGroupId || "").trim() || this.lastKnownGroupId;
    if (!target) return;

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

  async safeReply(chatId, text, settings, ctx = null) {
    if (!text) return;
    let payload = text;
    if (settings.mentionSender !== false && ctx?.phone) {
      payload = `@${ctx.phone} ${text}`;
    }
    try {
      await this.sendMessage(chatId, payload);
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
  return "#complaint / #maintenance / #report / #status / #pic / #tutup / #batal / #list / #ringkasan";
}

export { WHATSAPP_STATES };
export default WhatsAppService;
