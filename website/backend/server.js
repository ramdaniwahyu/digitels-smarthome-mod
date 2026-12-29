import http from "node:http";
import { isIP } from "node:net";
import { AuthInputError, authenticateUser, authStatus, confirmEmailVerification, createToken, createUser, deleteUser, listUsers, readBearerToken, registerUser, resendEmailVerification, setupInitialAdmin, updateUser, verifyToken } from "./auth.js";
import { SmartHomeBackend } from "./smarthome.js";
import { BotBackend } from "./features/bot.js";
import { MaterialsBackend } from "./features/materials.js";
import { ChecklistsBackend } from "./features/checklists.js";
import { TicketHistoryGate } from "./features/ticketHistoryGate.js";

const PORT = Number(process.env.BACKEND_PORT || 3001);
const app = new SmartHomeBackend();
const DEFAULT_JSON_LIMIT = 2 * 1024 * 1024;
const LANDING_JSON_LIMIT = 6 * 1024 * 1024;
const TUS_JSON_LIMIT = 12 * 1024 * 1024;
const KWH_REPORT_JSON_LIMIT = 18 * 1024 * 1024;
const FIRMWARE_JSON_LIMIT = 180 * 1024 * 1024;
const CHECKLIST_JSON_LIMIT = 24 * 1024 * 1024;
const TOKEN_PURCHASE_JSON_LIMIT = 12 * 1024 * 1024;
const TICKET_UPDATE_JSON_LIMIT = 90 * 1024 * 1024;
const authAttempts = new Map();

function limitPublicAuth(req, action) {
  const now = Date.now();
  for (const [key, value] of authAttempts) if (value.reset <= now) authAttempts.delete(key);
  const key = `${action}:${req.socket.remoteAddress || "unknown"}`;
  const entry = authAttempts.get(key) || { count: 0, reset: now + 10 * 60 * 1000 };
  entry.count += 1;
  authAttempts.set(key, entry);
  return entry.count <= 30;
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function sendBinary(res, status, payload, contentType) {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": payload.length,
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

async function readJson(req, options = {}) {
  const maxBytes = Number(options.maxBytes ?? DEFAULT_JSON_LIMIT);
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const error = new Error(`request terlalu besar, maksimal ${Math.round(maxBytes / 1024 / 1024)} MB`);
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function requireAuth(req, res) {
  const payload = verifyToken(readBearerToken(req));
  if (!payload) {
    sendJson(res, 401, { error: "unauthorized" });
    return null;
  }
  return payload;
}

function requireAdmin(user, res) {
  if (user.role !== "admin") {
    sendJson(res, 403, { error: "forbidden" });
    return false;
  }
  return true;
}

await app.init();
const bot = new BotBackend(app);
await bot.init();
const materials = new MaterialsBackend(app);
await materials.init().catch((error) => console.warn("[materials] inisialisasi gagal:", error.message));
const checklists = new ChecklistsBackend(app);
await checklists.init().catch((error) => console.warn("[checklists] inisialisasi gagal:", error.message));

const ticketHistoryGate = new TicketHistoryGate((path, options) => bot.botService(path, options));

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });

    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    if (url.pathname === "/api/health") return sendJson(res, 200, { ok: true, service: "engineeringTus-backend" });
    if (url.pathname === "/api/auth/status" && req.method === "GET") return sendJson(res, 200, await authStatus());
    if (url.pathname === "/api/landing" && req.method === "GET") return sendJson(res, 200, { landing: app.landing });
    if (url.pathname === "/api/tickets/summary" && req.method === "GET") {
      const safe = async (task) => {
        try {
          return await task();
        } catch {
          return null;
        }
      };
      const tickets = await safe(async () => {
        const stats = await bot.getPublicTicketStats();
        return stats.byStatus;
      });
      const smarthome = await safe(async () => {
        const result = { installed: 0, notInstalled: 0, old: 0, total: 0 };
        for (const room of await app.dbReadRooms()) {
          result.total += 1;
          if (room.smarthome_status === "updated") result.installed += 1;
          else if (room.smarthome_status === "old") result.old += 1;
          else result.notInstalled += 1;
        }
        return result;
      });
      const token = await safe(async () => {
        const [summary, balance] = await Promise.all([bot.getTokenPurchaseSummary(), bot.getTokenBalance()]);
        return { summary, balance };
      });
      return sendJson(res, 200, { counts: tickets, smarthome, token, updated_at: new Date().toISOString() });
    }
    if (url.pathname === "/api/tus-database" && req.method === "GET") return sendJson(res, 200, await app.loadTusDatabase());
    if (url.pathname === "/api/materials" && req.method === "GET") {
      try {
        return sendJson(res, 200, { materials: await materials.list() });
          } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname === "/api/electricity" && req.method === "GET") {
      await app.loadElectricityRooms();
      return sendJson(res, 200, { electricityRooms: app.electricityRooms });
    }

    // Halaman publik "Data Masuk" - ticket bot WhatsApp (tanpa auth)
    if (url.pathname === "/api/bot/incoming" && req.method === "GET") {
      return sendJson(res, 200, await bot.listIncomingTickets({
        page: url.searchParams.get("page"),
        query: url.searchParams.get("query"),
        type: url.searchParams.get("type"),
        status: url.searchParams.get("status"),
      }));
    }

    // Halaman publik "Token" - ringkasan saldo dan pembelian token (read-only, tanpa data kontak)
    if (url.pathname === "/api/bot/token-public" && req.method === "GET") {
      const [page, summary, balance] = await Promise.all([
        bot.listTokenPurchasePage({
          page: url.searchParams.get("page"),
          query: url.searchParams.get("query"),
        }),
        bot.getTokenPurchaseSummary(),
        bot.getTokenBalance(),
      ]);
      const purchases = page.purchases.map((purchase) => ({
        id: purchase.id,
        created_at: purchase.created_at,
        room_name: purchase.room_name,
        amount: purchase.amount,
        purpose: purchase.purpose,
        sender: purchase.sender,
        photo_url: purchase.photo_url,
      }));
      return sendJson(res, 200, { purchases, pagination: page.pagination, summary, balance });
    }

    if (url.pathname === "/api/auth/setup" && req.method === "POST") {
      const setupUser = await setupInitialAdmin(await readJson(req));
      const token = createToken({ sub: setupUser.email, uid: setupUser.id, role: setupUser.role });
      return sendJson(res, 201, { token, user: setupUser });
    }

    if (url.pathname === "/api/auth/login" && req.method === "POST") {
      const body = await readJson(req);
      const status = await authStatus();
      if (status.setup_required) return sendJson(res, 409, { error: "setup_required" });
      let loginUser;
      try {
        loginUser = await authenticateUser(body.email, body.password);
      } catch (error) {
        if (["email_unverified", "email_verification_sent"].includes(error.message)) return sendJson(res, 403, { error: error.message });
        throw error;
      }
      if (!loginUser) return sendJson(res, 401, { error: "invalid_credentials" });
      const token = createToken({ sub: loginUser.email, uid: loginUser.id, role: loginUser.role });
      return sendJson(res, 200, { token, user: loginUser });
    }

    if (url.pathname === "/api/auth/register" && req.method === "POST") {
      if (!limitPublicAuth(req, "register")) return sendJson(res, 429, { error: "Terlalu banyak percobaan. Coba lagi nanti." });
      const status = await authStatus();
      if (status.setup_required) return sendJson(res, 409, { error: "setup_required" });
      return sendJson(res, 201, await registerUser(await readJson(req)));
    }

    if (url.pathname === "/api/auth/verify-email" && req.method === "POST") {
      if (!limitPublicAuth(req, "verify")) return sendJson(res, 429, { error: "Terlalu banyak percobaan. Coba lagi nanti." });
      const body = await readJson(req);
      await confirmEmailVerification(body.token);
      return sendJson(res, 200, { ok: true });
    }

    if (url.pathname === "/api/auth/resend-verification" && req.method === "POST") {
      if (!limitPublicAuth(req, "resend")) return sendJson(res, 429, { error: "Terlalu banyak percobaan. Coba lagi nanti." });
      const body = await readJson(req);
      await resendEmailVerification(body.identity, body.password);
      return sendJson(res, 200, { ok: true });
    }

    // Clear lamp mappings from memory (public - no auth needed)
    if (url.pathname === "/api/lamp-mappings/clear" && req.method === "POST") {
      const before = app.lampMappings.length;
      app.lampMappings = [];
      return sendJson(res, 200, { ok: true, cleared: before, message: `Cleared ${before} mappings from memory` });
    }

    // OTA status endpoints (public - ESP32 can POST without auth) - must be before requireAuth!
    if (url.pathname === "/api/ota/status" && req.method === "POST") {
      const body = await readJson(req);
      console.log(`[OTA] POST status from ${req.socket.remoteAddress}:`, JSON.stringify(body));
      app.updateOtaStatus(body);
      return sendJson(res, 200, { ok: true });
    }
    if (url.pathname === "/api/ota/status" && req.method === "GET") {
      const status = app.getOtaStatus();
      if (status.status) {
        console.log(`[OTA] GET status:`, JSON.stringify(status.status));
      }
      return sendJson(res, 200, status);
    }

    const user = requireAuth(req, res);
    if (!user) return;

    if (url.pathname === "/api/auth/me") return sendJson(res, 200, { user: { id: user.uid, email: user.sub, role: user.role } });

    if (url.pathname === "/api/checklists" || url.pathname.startsWith("/api/checklists/")) {
      try {
        if (url.pathname === "/api/checklists" && req.method === "GET") {
          return sendJson(res, 200, await checklists.listByDate(url.searchParams.get("date")));
        }
        if (url.pathname === "/api/checklists/export" && req.method === "GET") {
          return sendJson(res, 200, await checklists.listRange(url.searchParams.get("from"), url.searchParams.get("to")));
        }
        if (url.pathname === "/api/checklists" && req.method === "POST") {
          const entry = await checklists.create(await readJson(req, { maxBytes: CHECKLIST_JSON_LIMIT }), user);
          return sendJson(res, 201, { entry });
        }
        if (req.method === "DELETE" && requireAdmin(user, res)) {
          return sendJson(res, 200, await checklists.remove(decodeURIComponent(url.pathname.split("/")[3])));
        }
        if (req.method === "DELETE") return;
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }

    // Bot Engineering hanya untuk admin; /api/bot/incoming bersifat publik dan ditangani sebelum auth.
    if (url.pathname.startsWith("/api/bot/") && !requireAdmin(user, res)) return;

    // ===================== BOT ENGINEERING =====================
    if (url.pathname === "/api/bot/events" && req.method === "GET") {
      return bot.streamEvents(res);
    }
    if (url.pathname === "/api/bot/status" && req.method === "GET") {
      return sendJson(res, 200, await bot.status());
    }
    if (url.pathname === "/api/bot/ticket-history" && req.method === "GET") {
      const result = await bot.botService("/bot/ticket-history");
      return sendJson(res, result.ok ? 200 : 503, result);
    }
    if (url.pathname === "/api/bot/ticket-history" && req.method === "POST") {
      try {
        const body = await readJson(req);
        const result = await ticketHistoryGate.start(body);
        return sendJson(res, result.ok ? 202 : (result.status || 503), result);
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname === "/api/bot/google-nest/devices" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      const result = await bot.discoverGoogleNestDevices();
      return sendJson(res, result.ok ? 200 : 502, result);
    }
    if (url.pathname === "/api/bot/stats" && req.method === "GET") {
      return sendJson(res, 200, { stats: await bot.getStats() });
    }
    if (url.pathname === "/api/bot/tickets" && req.method === "GET") {
      return sendJson(res, 200, await bot.listTicketPage({
        page: url.searchParams.get("page"),
        query: url.searchParams.get("query"),
        status: url.searchParams.get("status"),
        type: url.searchParams.get("type"),
      }));
    }
    if (url.pathname === "/api/bot/tickets/export" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, {
        tickets: await bot.listTicketsForExport({
          query: url.searchParams.get("query"),
          status: url.searchParams.get("status"),
          type: url.searchParams.get("type"),
        }),
      });
    }
    if (url.pathname === "/api/bot/token-purchases" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      const [page, summary, balance] = await Promise.all([
        bot.listTokenPurchasePage({
          page: url.searchParams.get("page"),
          query: url.searchParams.get("query"),
        }),
        bot.getTokenPurchaseSummary(),
        bot.getTokenBalance(),
      ]);
      return sendJson(res, 200, { ...page, summary, balance });
    }
    if (url.pathname === "/api/bot/token-purchases" && (req.method === "POST" || req.method === "PUT")) {
      try {
        const id = req.method === "PUT" ? String(url.searchParams.get("id") || "") : "";
        if (req.method === "PUT" && !id) return sendJson(res, 400, { error: "ID transaksi wajib diisi." });
        const body = await readJson(req, { maxBytes: TOKEN_PURCHASE_JSON_LIMIT });
        const purchase = await bot.saveManualTokenPurchase(body, id);
        return sendJson(res, req.method === "POST" ? 201 : 200, { purchase });
      } catch (error) {
        return sendJson(res, error instanceof SyntaxError ? 400 : (Number(error.statusCode || error.status) || 500), { error: error.message });
      }
    }
    if (url.pathname === "/api/bot/token-purchases/export" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, {
        purchases: await bot.listTokenPurchasesForExport({
          query: url.searchParams.get("query"),
        }),
      });
    }
    if (url.pathname === "/api/bot/token-purchases/photo" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      const id = url.searchParams.get("id") || "";
      if (!/^[a-zA-Z0-9]+$/.test(id)) return sendJson(res, 400, { error: "invalid_purchase_id" });
      const photo = await bot.getTokenPurchasePhoto(id);
      if (!photo) return sendJson(res, 404, { error: "token_photo_not_found" });
      return sendBinary(res, 200, photo.bytes, photo.contentType);
    }
    if (url.pathname === "/api/bot/token-balance" && req.method === "PUT") {
      if (!requireAdmin(user, res)) return;
      const body = await readJson(req);
      try {
        return sendJson(res, 200, { balance: await bot.saveTokenBalance(body.balance) });
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname === "/api/bot/token-alert" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      try {
        return sendJson(res, 200, { alert: await bot.getTokenAlert() });
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname === "/api/bot/token-alert" && req.method === "PUT") {
      if (!requireAdmin(user, res)) return;
      const body = await readJson(req);
      try {
        return sendJson(res, 200, { alert: await bot.saveTokenAlert(body) });
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname === "/api/bot/contacts" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      try {
        return sendJson(res, 200, { contacts: await bot.listWhatsAppContacts() });
      } catch (error) {
        return sendJson(res, 502, { error: error.message });
      }
    }
    if (url.pathname === "/api/bot/token-senders" && req.method === "PUT") {
      if (!requireAdmin(user, res)) return;
      const body = await readJson(req);
      try {
        return sendJson(res, 200, { settings: await bot.saveAllowedTokenSenders(body.allowed_sender_ids) });
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname === "/api/bot/token-admin-fee" && req.method === "PUT") {
      if (!requireAdmin(user, res)) return;
      const body = await readJson(req);
      try {
        return sendJson(res, 200, { balance: await bot.saveTokenAdminFee(body.admin_fee) });
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname === "/api/bot/token-balance/topup" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      const body = await readJson(req);
      try {
        return sendJson(res, 200, { balance: await bot.topUpTokenBalance(body.amount) });
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname === "/api/bot/tickets/photo" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      const photo = await bot.getTicketPhoto(
        url.searchParams.get("ticket_id") || "",
        url.searchParams.get("url") || "",
      );
      if (!photo) return sendJson(res, 404, { error: "ticket_photo_not_found" });
      return sendBinary(res, 200, photo.bytes, photo.contentType);
    }
    if (url.pathname === "/api/bot/tickets/dashboard-update" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      try {
        return await ticketHistoryGate.write(async () => {
          const body = await readJson(req, { maxBytes: TICKET_UPDATE_JSON_LIMIT });
          await bot.updateTicketFromDashboard(body, user.sub || "admin");
          return sendJson(res, 200, { ok: true });
        });
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname.startsWith("/api/bot/tickets/") && req.method === "PATCH") {
      if (!requireAdmin(user, res)) return;
      try {
        return await ticketHistoryGate.write(async () => {
          const ticketId = decodeURIComponent(url.pathname.split("/")[4]);
          const body = await readJson(req);
          let result = null;
          if (body.status) {
            result = await bot.changeTicketStatus(ticketId, body.status, body.note || "", user.sub || "admin");
          } else if (typeof body.pic === "string") {
            result = await bot.assignTicketPic(ticketId, body.pic, user.sub || "admin");
          } else {
            return sendJson(res, 400, { error: "invalid_payload" });
          }
          if (!result.ok) {
            const code = result.error === "ticket_not_found" ? 404 : 400;
            return sendJson(res, code, { error: result.error, allowed: result.allowed || null });
          }
          return sendJson(res, 200, { ticket: result.ticket });
        });
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname.startsWith("/api/bot/tickets/") && req.method === "DELETE") {
      if (!requireAdmin(user, res)) return;
      try {
        return await ticketHistoryGate.write(async () => {
          const ticketId = decodeURIComponent(url.pathname.split("/")[4]);
          const deleted = await bot.deleteTicket(ticketId);
          return sendJson(res, deleted ? 200 : 404, { ok: deleted });
        });
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname === "/api/bot/logs" && req.method === "GET") {
      const limit = Number(url.searchParams.get("limit") || 200);
      return sendJson(res, 200, { logs: await bot.listLogs(limit) });
    }
    if (url.pathname === "/api/bot/groups" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, await bot.groupAccess());
    }
    if (url.pathname === "/api/bot/groups" && req.method === "PUT") {
      if (!requireAdmin(user, res)) return;
      const body = await readJson(req);
      try {
        return sendJson(res, 200, await bot.saveAllowedGroups(body.allowed_group_ids));
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname === "/api/bot/checklist-reminder-groups" && req.method === "PUT") {
      if (!requireAdmin(user, res)) return;
      const body = await readJson(req);
      try {
        return sendJson(res, 200, { settings: await bot.saveChecklistReminderGroups(body.group_ids) });
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname === "/api/bot/schedule-groups" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, { groups: await bot.listAllowedWhatsAppGroups() });
    }
    if (url.pathname === "/api/bot/schedules" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, await bot.scheduleReport(100));
    }
    if (url.pathname === "/api/bot/schedules" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      const body = await readJson(req);
      try {
        const schedule = await bot.createSchedule(body, user.sub || "admin");
        return sendJson(res, 201, { schedule });
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname === "/api/bot/schedules/export" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, await bot.scheduleReport(500));
    }
    if (url.pathname.startsWith("/api/bot/schedules/") && req.method === "PATCH") {
      if (!requireAdmin(user, res)) return;
      const scheduleId = decodeURIComponent(url.pathname.split("/")[4]);
      const body = await readJson(req);
      if (typeof body.active !== "boolean") return sendJson(res, 400, { error: "invalid_active_value" });
      return sendJson(res, 200, { schedule: await bot.setScheduleActive(scheduleId, body.active) });
    }
    if (url.pathname.startsWith("/api/bot/schedules/") && req.method === "DELETE") {
      if (!requireAdmin(user, res)) return;
      const scheduleId = decodeURIComponent(url.pathname.split("/")[4]);
      await bot.deleteSchedule(scheduleId);
      return sendJson(res, 200, { ok: true });
    }
    if (url.pathname === "/api/bot/settings" && req.method === "GET") {
      return sendJson(res, 200, { settings: await bot.getSettings() });
    }
    if (url.pathname === "/api/bot/settings" && req.method === "PUT") {
      if (!requireAdmin(user, res)) return;
      const body = await readJson(req);
      const patch = body.settings || body;
      if (Object.prototype.hasOwnProperty.call(patch, "allowedTokenSenderIds")) {
        return sendJson(res, 400, { error: "Gunakan pengaturan kontak admin token." });
      }
      if (Object.prototype.hasOwnProperty.call(patch, "checklistReminderGroupIds")) {
        return sendJson(res, 400, { error: "Gunakan pengaturan grup pengingat checklist." });
      }
      if (Object.prototype.hasOwnProperty.call(patch, "tokenSourceGroupId") ||
          Object.prototype.hasOwnProperty.call(patch, "tokenSaveGroupId")) {
        const source = patch.tokenSourceGroupId;
        const target = patch.tokenSaveGroupId;
        if (typeof source !== "string" || typeof target !== "string" ||
            Boolean(source) !== Boolean(target) || (source && source === target)) {
          return sendJson(res, 400, { error: "Pilih dua grup berbeda, atau kosongkan keduanya." });
        }
        const current = await bot.getSettings();
        const allowed = new Set(Array.isArray(current.allowedGroupIds) ? current.allowedGroupIds : []);
        if (source && (!allowed.has(source) || !allowed.has(target))) {
          return sendJson(res, 400, { error: "Kedua grup harus diizinkan pada halaman Grup Bot." });
        }
      }
      if (Object.prototype.hasOwnProperty.call(patch, "googleNestIp")) {
        const ip = String(patch.googleNestIp || "").trim();
        if (ip && isIP(ip) !== 4) {
          return sendJson(res, 400, { error: "Alamat Google Nest harus berupa alamat IPv4 yang valid." });
        }
        patch.googleNestIp = ip;
      }
      return sendJson(res, 200, { settings: await bot.saveSettings(patch) });
    }
    if (url.pathname.match(/^\/api\/bot\/session\/[a-z]+$/) && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      const action = url.pathname.split("/").pop();
      const result = await bot.control(action);
      return sendJson(res, result.ok ? 200 : 500, result);
    }
    if (url.pathname === "/api/bot/send" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      const body = await readJson(req);
      const result = await bot.sendMessage(body.chatId, body.text);
      return sendJson(res, result.ok ? 200 : 500, result);
    }

    // Room Database CRUD endpoints (requires auth)
    if (url.pathname === "/api/rooms" && req.method === "GET") {
      const rooms = await app.dbReadRooms();
      return sendJson(res, 200, { rooms });
    }
    if (url.pathname === "/api/rooms" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 201, await app.dbCreateRoom(await readJson(req)));
    }
    if (url.pathname.startsWith("/api/rooms/") && req.method === "PUT") {
      if (!requireAdmin(user, res)) return;
      const roomName = decodeURIComponent(url.pathname.split("/")[3]);
      return sendJson(res, 200, await app.dbUpdateRoom(roomName, await readJson(req)));
    }
    if (url.pathname.startsWith("/api/rooms/") && req.method === "DELETE") {
      if (!requireAdmin(user, res)) return;
      const roomName = decodeURIComponent(url.pathname.split("/")[3]);
      return sendJson(res, 200, await app.dbDeleteRoom(roomName));
    }
    if (url.pathname.match(/^\/api\/rooms\/[^/]+\/regenerate-aes$/) && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      const roomName = decodeURIComponent(url.pathname.split("/")[3]);
      return sendJson(res, 200, await app.dbRegenerateAesKey(roomName));
    }

    if (url.pathname === "/api/users" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, { users: await listUsers() });
    }
    if (url.pathname === "/api/landing" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, await app.updateLandingContent(await readJson(req, { maxBytes: LANDING_JSON_LIMIT })));
    }
    if (url.pathname === "/api/electricity" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, await app.saveElectricityRoom(await readJson(req)));
    }
    if (url.pathname === "/api/electricity/kwh-report" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, await app.saveKwhReport(await readJson(req, { maxBytes: KWH_REPORT_JSON_LIMIT })));
    }
    if (url.pathname === "/api/materials" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      try {
        return sendJson(res, 200, { material: await materials.create(await readJson(req)) });
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname.startsWith("/api/materials/") && ["PUT", "DELETE"].includes(req.method)) {
      if (!requireAdmin(user, res)) return;
      const itemId = decodeURIComponent(url.pathname.split("/")[3]);
      try {
        if (req.method === "DELETE") return sendJson(res, 200, await materials.remove(itemId));
        return sendJson(res, 200, { material: await materials.update(itemId, await readJson(req)) });
      } catch (error) {
        return sendJson(res, Number(error.statusCode) || 500, { error: error.message });
      }
    }
    if (url.pathname === "/api/tus-database" && req.method === "PUT") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, await app.saveTusDatabase(await readJson(req, { maxBytes: TUS_JSON_LIMIT })));
    }
    if (url.pathname.startsWith("/api/electricity/") && req.method === "DELETE") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, await app.deleteElectricityRoom(decodeURIComponent(url.pathname.split("/").pop())));
    }

    // Lamp Mappings CRUD endpoints
    if (url.pathname === "/api/lamp-mappings" && req.method === "GET") {
      return sendJson(res, 200, { lampMappings: app.lampMappings });
    }
    if (url.pathname === "/api/lamp-mappings" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 201, await app.saveLampMapping(await readJson(req)));
    }
    if (url.pathname.startsWith("/api/lamp-mappings/") && req.method === "DELETE") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, await app.deleteLampMapping(decodeURIComponent(url.pathname.split("/").pop())));
    }
    if (url.pathname === "/api/lamp-mappings" && req.method === "PUT") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, await app.saveLampMapping(await readJson(req)));
    }

    if (url.pathname === "/api/users" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 201, { user: await createUser(await readJson(req)) });
    }
    if (url.pathname.startsWith("/api/users/") && req.method === "PATCH") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, { user: await updateUser(decodeURIComponent(url.pathname.split("/").pop()), await readJson(req)) });
    }
    if (url.pathname.startsWith("/api/users/") && req.method === "DELETE") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, await deleteUser(decodeURIComponent(url.pathname.split("/").pop())));
    }
    if (url.pathname === "/api/state" && req.method === "GET") return sendJson(res, 200, app.snapshot());
    if (url.pathname === "/api/state/logs" && req.method === "DELETE") return sendJson(res, 200, app.clearLogs());
    if (url.pathname === "/api/config" && req.method === "POST") return sendJson(res, 200, await app.updateConfig(await readJson(req)));
    if (url.pathname === "/api/rooms/select" && req.method === "POST") {
      const body = await readJson(req);
      return sendJson(res, 200, await app.selectRoom(body.room_id));
    }
    if (url.pathname === "/api/firmwares/upload" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 201, await app.uploadFirmware(await readJson(req, { maxBytes: FIRMWARE_JSON_LIMIT })));
    }
    if (url.pathname === "/api/firmwares" && req.method === "GET") {
      if (!requireAdmin(user, res)) return;
      const firmwares = await app.listFirmwares();
      return sendJson(res, 200, { firmwares });
    }
    if (url.pathname === "/api/mqtt/toggle" && req.method === "POST") return sendJson(res, 200, app.connectMqtt());

    if (url.pathname === "/api/commands" && req.method === "POST") {
      const body = await readJson(req);
      const result = await app.publish(body.path, body.payload ?? "", body.options ?? {});
      return sendJson(res, 200, result);
    }
    if (url.pathname === "/api/lamp-mappings/sync" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      await app.requestAllMappingsFromGateway();
      return sendJson(res, 200, { ok: true, message: "Request mapping dikirim ke gateway" });
    }
    // Cleanup duplicates endpoint
    if (url.pathname === "/api/lamp-mappings/cleanup" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      const before = app.lampMappings.length;
      app.lampMappings = app.cleanupDuplicateMappings(app.lampMappings);
      const after = app.lampMappings.length;
      await app.persistLampMappings();
      return sendJson(res, 200, { ok: true, before, after, removed: before - after, message: `Removed ${before - after} duplicate mappings` });
    }
    // Rebuild all mapping IDs endpoint - FULL CLEANUP
    if (url.pathname === "/api/lamp-mappings/rebuild" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;

      // Delete ALL lamp_mappings records from PocketBase
      try {
        await app.ensurePocketBaseAuth();
        const records = await app.pb.collection(POCKETBASE_LAMP_MAPPINGS_COLLECTION).getFullList();
        let deleted = 0;
        for (const r of records) {
          await app.pb.collection(POCKETBASE_LAMP_MAPPINGS_COLLECTION).delete(r.id);
          deleted++;
        }

        // Clear in-memory
        app.lampMappings = [];

        // Request gateway to resend all mappings
        await app.requestAllMappingsFromGateway();

        return sendJson(res, 200, { ok: true, deleted, message: `Deleted ${deleted} records. Requesting fresh data from gateway...` });
      } catch (error) {
        return sendJson(res, 500, { error: error.message });
      }
    }
    // Debug endpoint for lamp mappings
    if (url.pathname === "/api/lamp-mappings/debug" && req.method === "GET") {
      const rooms = app.config.rooms || [];
      const selectedRoom = app.activeRoom();
      const mqttConnected = app.client?.connected || false;
      return sendJson(res, 200, {
        lampMappingsCount: app.lampMappings?.length || 0,
        lampMappings: app.lampMappings,
        roomsCount: rooms.length,
        selectedRoom: selectedRoom ? { id: selectedRoom.id, room_name: selectedRoom.room_name, base_topic: selectedRoom.base_topic } : null,
        mqttConnected,
        recentLogs: app.logs?.slice(-10) || [],
      });
    }

    // Debug endpoint for MQTT connection status
    if (url.pathname === "/api/debug/mqtt" && req.method === "GET") {
      return sendJson(res, 200, {
        connection: app.connection,
        mqttStats: app.mqttStats,
        clientConnected: app.client?.connected || false,
        brokerUrl: app.config.brokerUrl,
        activeRoom: app.activeRoom()?.base_topic || null,
        recentLogs: app.logs?.slice(-20) || [],
      });
    }

    return sendJson(res, 404, { error: "not_found" });
  } catch (error) {
    if (error instanceof AuthInputError) return sendJson(res, error.statusCode, { error: error.message });
    console.error(`[backend] ${req.method} ${req.url} failed:`, error);
    return sendJson(res, 500, { error: error.message });
  }
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`[backend] Port ${PORT} sudah dipakai. Backend kemungkinan sudah berjalan, atau hentikan proses lama lalu jalankan ulang.`);
    process.exit(1);
  }
  throw error;
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[backend] engineeringTus API listening on http://0.0.0.0:${PORT}`);
});
