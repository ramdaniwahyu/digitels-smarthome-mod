import http from "node:http";
import { authenticateUser, authStatus, createToken, createUser, deleteUser, listUsers, readBearerToken, setupInitialAdmin, updateUser, verifyToken } from "./auth.js";
import { SmartHomeBackend } from "./smarthome.js";

const PORT = Number(process.env.BACKEND_PORT || 3001);
const app = new SmartHomeBackend();
const DEFAULT_JSON_LIMIT = 2 * 1024 * 1024;
const LANDING_JSON_LIMIT = 6 * 1024 * 1024;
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

await app.init();

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });

    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    if (url.pathname === "/api/health") return sendJson(res, 200, { ok: true, service: "engineeringTus-backend" });
    if (url.pathname === "/api/auth/status" && req.method === "GET") return sendJson(res, 200, await authStatus());
    if (url.pathname === "/api/landing" && req.method === "GET") return sendJson(res, 200, { landing: app.landing });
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

    const user = requireAuth(req, res);
    if (!user) return;

    if (url.pathname === "/api/auth/me") return sendJson(res, 200, { user: { id: user.uid, email: user.sub, role: user.role } });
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
    if (url.pathname.startsWith("/api/electricity/") && req.method === "DELETE") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 200, await app.deleteElectricityRoom(decodeURIComponent(url.pathname.split("/").pop())));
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
    if (url.pathname === "/api/provisioning/rooms" && req.method === "POST") return sendJson(res, 201, await app.createRoom(await readJson(req)));
    if (url.pathname.startsWith("/api/provisioning/rooms/") && req.method === "DELETE") {
      return sendJson(res, 200, await app.deleteRoom(decodeURIComponent(url.pathname.split("/").pop())));
    }
    if (url.pathname === "/api/provisioning/gateways" && req.method === "POST") return sendJson(res, 201, await app.registerGateway(await readJson(req)));
    if (url.pathname.startsWith("/api/provisioning/gateways/") && req.method === "DELETE") {
      return sendJson(res, 200, await app.deleteGateway(decodeURIComponent(url.pathname.split("/").pop())));
    }
    if (url.pathname === "/api/provisioning/assign" && req.method === "POST") return sendJson(res, 200, await app.assignGateway(await readJson(req)));
    if (url.pathname === "/api/firmwares/upload" && req.method === "POST") {
      if (!requireAdmin(user, res)) return;
      return sendJson(res, 201, await app.uploadFirmware(await readJson(req, { maxBytes: FIRMWARE_JSON_LIMIT })));
    }
    if (url.pathname === "/api/mqtt/toggle" && req.method === "POST") return sendJson(res, 200, app.connectMqtt());
    if (url.pathname === "/api/commands" && req.method === "POST") {
      const body = await readJson(req);
      const result = await app.publish(body.path, body.payload ?? "", body.options ?? {});
      return sendJson(res, 200, result);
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
