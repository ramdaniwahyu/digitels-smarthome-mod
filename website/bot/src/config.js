import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const BOT_ROOT = path.resolve(ROOT, "..");

const ENV_FILES = [
  path.join(BOT_ROOT, ".env"),
  path.join(BOT_ROOT, ".env.local"),
  path.join(ROOT, ".env"),
];

function parseEnvLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  const index = trimmed.indexOf("=");
  if (index <= 0) return null;
  const key = trimmed.slice(0, index).trim();
  let value = trimmed.slice(index + 1).trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  return [key, value];
}

for (const file of ENV_FILES) {
  if (!fs.existsSync(file)) continue;
  const content = fs.readFileSync(file, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const parsed = parseEnvLine(line);
    if (!parsed) continue;
    const [key, value] = parsed;
    if (process.env[key] == null) process.env[key] = value;
  }
}

function normalizeUrl(value = "") {
  return String(value).trim().replace(/\/+$/, "");
}

export const config = {
  port: Number(process.env.BOT_PORT || process.env.BACKEND_PORT_BOT || 3002),
  serviceToken: process.env.BOT_SERVICE_TOKEN || "",

  pocketbaseUrl: normalizeUrl(process.env.POCKETBASE_URL || process.env.PB_URL || ""),
  pocketbaseEmail: process.env.POCKETBASE_EMAIL || process.env.PB_EMAIL || "",
  pocketbasePassword: process.env.POCKETBASE_PASSWORD || process.env.PB_PASSWORD || "",

  ticketsCollection: process.env.POCKETBASE_BOT_TICKETS_COLLECTION || "bot_tickets",
  logsCollection: process.env.POCKETBASE_BOT_LOGS_COLLECTION || "bot_logs",
  settingsCollection: process.env.POCKETBASE_BOT_SETTINGS_COLLECTION || "bot_settings",
  roomsCollection: process.env.POCKETBASE_ROOMS_COLLECTION || "rooms",

  sessionDir: process.env.WHATSAPP_SESSION_DIR || path.join(ROOT, "data", "session"),
  sessionName: process.env.WHATSAPP_SESSION_NAME || "engineeringtus",

  puppeteerExecutablePath: process.env.PUPPETEER_EXECUTABLE_PATH || "",
  puppeteerHeadless: process.env.WHATSAPP_HEADLESS !== "false",
  // Auto start session saat service boot
  autoStart: process.env.BOT_AUTO_START !== "false",

  siteUrl: normalizeUrl(process.env.BOT_SITE_URL || ""),
  timezone: process.env.BOT_TIMEZONE || "Asia/Makassar",
  googleNestIp: String(process.env.GOOGLE_NEST_IP || "").trim(),
  googleNestDiscoveryDir: String(process.env.GOOGLE_NEST_DISCOVERY_DIR || "").trim(),
};

export default config;
