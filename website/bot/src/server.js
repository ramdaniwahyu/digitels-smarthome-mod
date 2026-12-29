import http from "node:http";
import { pathToFileURL } from "node:url";
import { isIP } from "node:net";
import config from "./config.js";
import { BotStore } from "./store.js";
import { WhatsAppService, downloadPhotoAttachment } from "./whatsapp.js";
import { VIDEO_INPUT_MAX_BYTES, VIDEO_INPUT_TYPES } from "./media.js";
import { computeStats, summaryText } from "./commands.js";
import { discoverGoogleNestDevices } from "./googleNestDiscoveryClient.js";
import { TicketHistoryJob } from "./ticketHistoryJob.js";

const store = new BotStore();
const whatsapp = new WhatsAppService({ store });
const ticketHistory = new TicketHistoryJob({ whatsapp, store });
const sseClients = new Set();

whatsapp.onEvent((event) => {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
});

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,x-bot-token",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

async function readJson(req, { maxBytes = Infinity } = {}) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const error = new Error("Ukuran permintaan dokumentasi terlalu besar.");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function authorized(req) {
  if (!config.serviceToken) return true;
  const header = req.headers["x-bot-token"];
  return header === config.serviceToken;
}

async function handle(req, res, url) {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });

  if (url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "engineeringtus-bot", state: whatsapp.state });
  }

  if (!authorized(req)) {
    return sendJson(res, 401, { error: "unauthorized" });
  }

  if (url.pathname === "/bot/status" && req.method === "GET") {
    const settings = await store.getSettings();
    return sendJson(res, 200, { ...whatsapp.status(), settings });
  }

  if (url.pathname === "/bot/groups" && req.method === "GET") {
    return sendJson(res, 200, { groups: await whatsapp.listGroups() });
  }

  if (url.pathname === "/bot/ticket-history" && req.method === "GET") {
    return sendJson(res, 200, { job: ticketHistory.state });
  }
  if (url.pathname === "/bot/ticket-history" && req.method === "POST") {
    try {
      return sendJson(res, 202, { job: ticketHistory.start(await readJson(req)) });
    } catch (error) {
      return sendJson(res, ticketHistory.state.status === "running" ? 409 : 400, { error: error.message });
    }
  }

  if (url.pathname === "/bot/contacts" && req.method === "GET") {
    try {
      return sendJson(res, 200, { contacts: await whatsapp.listContacts() });
    } catch (error) {
      return sendJson(res, 502, { error: error.message });
    }
  }

  if (url.pathname === "/bot/send-document" && req.method === "POST") {
    try {
      const body = await readJson(req);
      if (!body.chatId || !body.base64 || !body.filename) {
        return sendJson(res, 400, { error: "chatId, filename, dan base64 wajib diisi" });
      }
      await whatsapp.sendDocument(String(body.chatId), {
        base64: String(body.base64),
        filename: String(body.filename),
        mimetype: String(body.mimetype || "application/octet-stream"),
        caption: String(body.caption || ""),
      });
      return sendJson(res, 200, { ok: true });
    } catch (error) {
      return sendJson(res, 500, { error: error.message });
    }
  }

  if (url.pathname === "/bot/google-nest/devices" && req.method === "GET") {
    try {
      const devices = await discoverGoogleNestDevices({
        directory: config.googleNestDiscoveryDir,
      });
      return sendJson(res, 200, { devices });
    } catch (error) {
      return sendJson(res, 502, { error: error.message });
    }
  }

  if (url.pathname === "/bot/events" && req.method === "GET") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });
    res.write(`data: ${JSON.stringify({ type: "hello", payload: whatsapp.status() })}\n\n`);
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
    return undefined;
  }

  if (
    req.method === "POST" && ticketHistory.state.status === "running" &&
    ["/bot/start", "/bot/stop", "/bot/restart", "/bot/logout", "/bot/reset"].includes(url.pathname)
  ) {
    return sendJson(res, 423, { error: "Sesi WhatsApp tidak dapat diubah saat pemulihan ticket berlangsung." });
  }
  if (url.pathname === "/bot/start" && req.method === "POST") {
    return sendJson(res, 200, await whatsapp.start());
  }
  if (url.pathname === "/bot/stop" && req.method === "POST") {
    return sendJson(res, 200, await whatsapp.stop());
  }
  if (url.pathname === "/bot/restart" && req.method === "POST") {
    await whatsapp.stop();
    return sendJson(res, 200, await whatsapp.start());
  }
  if (url.pathname === "/bot/logout" && req.method === "POST") {
    return sendJson(res, 200, await whatsapp.logout());
  }
  if (url.pathname === "/bot/reset" && req.method === "POST") {
    return sendJson(res, 200, await whatsapp.resetSession());
  }

  if (url.pathname === "/bot/send" && req.method === "POST") {
    try {
      const body = await readJson(req);
      if (!body.chatId || !body.text) {
        return sendJson(res, 400, { error: "chatId dan text wajib diisi" });
      }
      await whatsapp.sendMessage(String(body.chatId), String(body.text));
      return sendJson(res, 200, { ok: true });
    } catch (error) {
      return sendJson(res, 500, { error: error.message });
    }
  }

  if (url.pathname === "/bot/settings" && req.method === "GET") {
    const settings = await store.getSettings();
    return sendJson(res, 200, {
      settings: { ...settings, googleNestIp: settings.googleNestIp ?? config.googleNestIp },
    });
  }
  if (url.pathname === "/bot/settings" && req.method === "PUT") {
    const body = await readJson(req);
    const patch = body.settings || body;
    if (Object.prototype.hasOwnProperty.call(patch, "googleNestIp")) {
      const ip = String(patch.googleNestIp || "").trim();
      if (ip && isIP(ip) !== 4) {
        return sendJson(res, 400, { error: "Alamat Google Nest harus berupa alamat IPv4 yang valid." });
      }
      patch.googleNestIp = ip;
    }
    const settings = await store.saveSettings(patch);
    if (Object.prototype.hasOwnProperty.call(patch, "googleNestIp")) {
      whatsapp.setGoogleNestIp(patch.googleNestIp);
    }
    return sendJson(res, 200, {
      settings: { ...settings, googleNestIp: settings.googleNestIp ?? config.googleNestIp },
    });
  }

  if (url.pathname === "/bot/tickets" && req.method === "GET") {
    const tickets = await store.listTickets();
    return sendJson(res, 200, { tickets, stats: computeStats(tickets) });
  }

  if (url.pathname === "/bot/tickets/dashboard-update" && req.method === "POST") {
    try {
      const body = await readJson(req, { maxBytes: 90 * 1024 * 1024 });
      if (ticketHistory.state.status === "running") {
        return sendJson(res, 423, { error: "Perubahan ticket dijeda selama pemulihan riwayat." });
      }
      if (typeof body.ticketId !== "string" || !body.ticketId.trim() ||
          typeof body.status !== "string" || typeof body.expectedStatus !== "string" ||
          typeof body.pic !== "string" || body.pic.length > 80 ||
          typeof body.note !== "string" || body.note.length > 500 ||
          typeof body.author !== "string" || !body.author.trim() || body.author.length > 80 ||
          !Array.isArray(body.media) || body.media.length > 20) {
        return sendJson(res, 400, { error: "Data perubahan ticket tidak valid." });
      }
      const photos = [];
      const validatedMedia = [];
      let totalBytes = 0;
      let videoCount = 0;
      for (const item of body.media) {
        const type = typeof item?.type === "string" ? item.type.toLowerCase() : "";
        const data = typeof item?.data === "string" ? item.data : "";
        const video = VIDEO_INPUT_TYPES.has(type);
        if (!video && !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(type)) {
          return sendJson(res, 400, { error: "Format foto atau video tidak didukung." });
        }
        if (video && ++videoCount > 1) {
          return sendJson(res, 400, { error: "Maksimal satu video setiap penyimpanan." });
        }
        if (!data || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
          return sendJson(res, 400, { error: "Data lampiran tidak valid." });
        }
        const bytes = Buffer.from(data, "base64");
        if (bytes.toString("base64") !== data) {
          return sendJson(res, 400, { error: "Data lampiran tidak valid." });
        }
        totalBytes += bytes.length;
        if (totalBytes > VIDEO_INPUT_MAX_BYTES) {
          return sendJson(res, 400, { error: "Total lampiran maksimal 64 MB." });
        }
        validatedMedia.push({ type, data, video });
      }
      for (const { type, data, video } of validatedMedia) {
        const downloaded = await downloadPhotoAttachment({
          hasMedia: true,
          type: video ? "video" : "image",
          _data: { mimetype: type },
          async downloadMedia() { return { mimetype: type, data }; },
        }, { allowVideo: true });
        if (downloaded.error) return sendJson(res, 400, { error: downloaded.error });
        photos.push(downloaded.photo);
      }
      if (ticketHistory.state.status === "running") {
        return sendJson(res, 423, { error: "Perubahan ticket dijeda selama pemulihan riwayat." });
      }
      const result = await store.updateTicketFromDashboard(body.ticketId, {
        status: body.status,
        expectedStatus: body.expectedStatus,
        pic: body.pic,
        note: body.note,
        author: body.author.trim(),
        photos,
      });
      if (!result.ok) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, { ok: true });
    } catch (error) {
      return sendJson(res, error.statusCode || 500, { error: error.message });
    }
  }

  if (url.pathname === "/bot/logs" && req.method === "GET") {
    const limit = Number(url.searchParams.get("limit") || 200);
    return sendJson(res, 200, { logs: await store.listLogs(limit) });
  }

  if (url.pathname === "/bot/summary" && req.method === "GET") {
    const tickets = await store.listTickets();
    return sendJson(res, 200, { text: summaryText(tickets) });
  }

  return sendJson(res, 404, { error: "not_found" });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  handle(req, res, url).catch((error) => {
    console.error(`[bot] ${req.method} ${req.url} gagal:`, error);
    sendJson(res, 500, { error: error.message });
  });
});

export { server, store, whatsapp };

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

async function bootstrap() {
  await store.init();
  whatsapp.startScheduleScheduler();
  const settings = await store.getSettings();
  whatsapp.setGoogleNestIp(settings.googleNestIp ?? config.googleNestIp);
  if (config.autoStart) {
    if (settings.enabled !== false) {
      console.log("[bot] memulai sesi WhatsApp...");
      await whatsapp.start();
    }
  }
  server.listen(config.port, "0.0.0.0", () => {
    console.log(`[bot] engineeringTus Bot API listening on http://0.0.0.0:${config.port}`);
  });
}

if (isDirectRun) {
  bootstrap().catch((error) => {
    console.error("[bot] bootstrap gagal:", error);
    process.exit(1);
  });
}

process.on("SIGTERM", async () => {
  await whatsapp.stop();
  process.exit(0);
});
