import http from "node:http";
import { pathToFileURL } from "node:url";
import { isIP } from "node:net";
import config from "./config.js";
import { BotStore } from "./store.js";
import { WhatsAppService } from "./whatsapp.js";
import { computeStats, summaryText } from "./commands.js";
import { discoverGoogleNestDevices } from "./googleNestDiscoveryClient.js";

const store = new BotStore();
const whatsapp = new WhatsAppService({ store });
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

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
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
