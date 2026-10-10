import http from "node:http";
import fs from "node:fs/promises";
import { authenticateUser, authStatus, createToken, createUser, deleteUser, listUsers, readBearerToken, setupInitialAdmin, updateUser, verifyToken } from "./auth.js";
import { SmartHomeBackend } from "./smarthome.js";

const PORT = Number(process.env.BACKEND_PORT || 3001);
const app = new SmartHomeBackend();
const TUS_DATABASE_FILE = new URL("./data/tus-database.json", import.meta.url);
const KWH_REPORT_DIR = new URL("./data/kwh-reports/", import.meta.url);
const DEFAULT_JSON_LIMIT = 2 * 1024 * 1024;
const LANDING_JSON_LIMIT = 6 * 1024 * 1024;
const TUS_JSON_LIMIT = 12 * 1024 * 1024;
const KWH_REPORT_JSON_LIMIT = 18 * 1024 * 1024;
const FIRMWARE_JSON_LIMIT = 180 * 1024 * 1024;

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

async function readJson(req, options = {}) {
  const maxBytes = Number(options.maxBytes ?? DEFAULT_JSON_LIMIT);
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error(`request terlalu besar, maksimal ${Math.round(maxBytes / 1024 / 1024)} MB`);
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

async function readTusDatabase() {
  try {
    return JSON.parse(await fs.readFile(TUS_DATABASE_FILE, "utf8"));
  } catch {
    return null;
  }
}

async function writeTusDatabase(input = {}) {
  if (!Array.isArray(input.workbooks)) throw new Error("format database TUS tidak valid");
  await fs.mkdir(new URL("./data/", import.meta.url), { recursive: true });
  const payload = {
    workbooks: input.workbooks,
    updated_at: new Date().toISOString(),
  };
  await fs.writeFile(TUS_DATABASE_FILE, JSON.stringify(payload, null, 2));
  return payload;
}

async function writeKwhReport(input = {}) {
  const date = String(input.date || "").trim();
  const rawBase64 = String(input.file_base64 || "").replace(/^data:.*?;base64,/, "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("tanggal report KWH tidak valid");
  if (!rawBase64) throw new Error("file report KWH kosong");

  const buffer = Buffer.from(rawBase64, "base64");
  await fs.mkdir(KWH_REPORT_DIR, { recursive: true });
  const fileName = `pendataan-kwh-${date}.xlsx`;
  await fs.writeFile(new URL(fileName, KWH_REPORT_DIR), buffer);
  return {
    ok: true,
    file: fileName,
    saved_at: new Date().toISOString(),
  };
}

await app.init();

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });

    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    if (url.pathname === "/api/health") return sendJson(res, 200, { ok: true, service: "engineeringTus-backend" });
    if (url.pathname === "/api/auth/status" && req.method === "GET") return sendJson(res, 200, await authStatus());
    if (url.pathname === "/api/landing" && req.method === "GET") return sendJson(res, 200, { landing: app.landing });
    if (url.pathname === "/api/tus-database" && req.method === "GET") return sendJson(res, 200, await readTusDatabase() || { workbooks: null });
    if (url.pathname === "/api/electricity" && req.method === "GET") {
      await app.loadElectricityRooms();
      return sendJson(res, 200, { electricityRooms: app.electricityRooms });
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
      let loginUser = null;
      try {
        loginUser = await authenticateUser(body.email, body.password);
      } catch (error) {
        if (error.message === "email_not_verified") return sendJson(res, 403, { error: "email_not_verified" });
        if (error.message === "email_verification_sent") return sendJson(res, 403, { error: "email_verification_sent" });
        throw error;
      }
      if (!loginUser) return sendJson(res, 401, { error: "invalid_credentials" });
      const token = createToken({ sub: loginUser.email, uid: loginUser.id, role: loginUser.role });
      return sendJson(res, 200, { token, user: loginUser });
    }

    if (url.pathname === "/api/auth/register" && req.method === "POST") {
      const status = await authStatus();
      if (status.setup_required) return sendJson(res, 409, { error: "setup_required" });
      const body = await readJson(req);
      const registeredUser = await createUser({ ...body, role: "user", active: true });
      return sendJson(res, 201, { user: registeredUser, verification_required: !registeredUser.verified });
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
      return sendJson(res, 200, await writeKwhReport(await readJson(req, { maxBytes: KWH_REPORT_JSON_LIMIT })));
    }
    if (url.pathname === "/api/tus-database" && req.method === "PUT") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, await writeTusDatabase(await readJson(req, { maxBytes: TUS_JSON_LIMIT })));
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
