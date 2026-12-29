import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import ffmpegPath from "ffmpeg-static";

process.env.BOT_SERVICE_TOKEN = "token-uji";
process.env.BOT_AUTO_START = "false";

const { server, store } = await import("../src/server.js");

let baseUrl = "";

test.before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(() => {
  server.close();
});

const authed = (extra = {}) => ({
  headers: { "Content-Type": "application/json", "x-bot-token": "token-uji" },
  ...extra,
});

test("GET /health terbuka tanpa token", async () => {
  const response = await fetch(`${baseUrl}/health`);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.ok, true);
  assert.equal(data.service, "engineeringtus-bot");
});

test("endpoint bot menolak request tanpa token", async () => {
  const response = await fetch(`${baseUrl}/bot/status`);
  assert.equal(response.status, 401);
  const data = await response.json();
  assert.equal(data.error, "unauthorized");
});

test("riwayat ticket memerlukan token dan menolak grup tidak valid", async () => {
  const unauthorized = await fetch(`${baseUrl}/bot/ticket-history`);
  assert.equal(unauthorized.status, 401);
  const invalid = await fetch(`${baseUrl}/bot/ticket-history`, authed({
    method: "POST",
    body: JSON.stringify({ from: "2026-12-20", to: "2026-12-22", source_group_ids: [], report_group_id: "" }),
  }));
  assert.equal(invalid.status, 400);
});

test("GET /bot/status mengembalikan status sesi", async () => {
  const response = await fetch(`${baseUrl}/bot/status`, authed());
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(typeof data.state === "string");
  assert.ok("qr" in data);
  assert.ok("settings" in data);
});

test("GET /bot/settings mengembalikan pengaturan default", async () => {
  const response = await fetch(`${baseUrl}/bot/settings`, authed());
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.settings.prefix, "#");
  assert.equal(typeof data.settings.enabled, "boolean");
});

test("GET /bot/tickets mengembalikan array ticket", async () => {
  const response = await fetch(`${baseUrl}/bot/tickets`, authed());
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(Array.isArray(data.tickets));
  assert.ok(data.stats);
});

test("dashboard ticket menerima keterangan dan foto, serta menolak data lampiran salah", async () => {
  const original = store.updateTicketFromDashboard;
  let saved;
  store.updateTicketFromDashboard = async (id, input) => {
    saved = { id, ...input };
    return { ok: true };
  };
  const payload = {
    ticketId: "tkt1", status: "SELESAI", expectedStatus: "BARU",
    pic: "Budi", note: "Selesai", author: "admin",
    media: [{ type: "image/png", data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64") }],
  };
  try {
    const response = await fetch(`${baseUrl}/bot/tickets/dashboard-update`, authed({
      method: "POST", body: JSON.stringify(payload),
    }));
    assert.equal(response.status, 200);
    assert.equal(saved.id, "tkt1");
    assert.equal(saved.note, "Selesai");
    assert.equal(saved.photos[0].mimeType, "image/png");

    const mov = execFileSync(ffmpegPath, [
      "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=64x64:r=10",
      "-t", "0.3", "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mov", "pipe:1",
    ]);
    const videoResponse = await fetch(`${baseUrl}/bot/tickets/dashboard-update`, authed({
      method: "POST",
      body: JSON.stringify({ ...payload, media: [{ type: "video/quicktime", data: mov.toString("base64") }] }),
    }));
    assert.equal(videoResponse.status, 200);
    assert.equal(saved.photos[0].mimeType, "video/mp4");
    assert.equal(saved.photos[0].data.toString("ascii", 4, 8), "ftyp");

    const invalid = await fetch(`${baseUrl}/bot/tickets/dashboard-update`, authed({
      method: "POST",
      body: JSON.stringify({ ...payload, media: [{ type: "image/png", data: "bm90IGFuIGltYWdl" }] }),
    }));
    assert.equal(invalid.status, 400);
    assert.match((await invalid.json()).error, /foto yang valid/);
    const tooManyVideos = await fetch(`${baseUrl}/bot/tickets/dashboard-update`, authed({
      method: "POST",
      body: JSON.stringify({ ...payload, media: [
        { type: "video/mp4", data: "dGVzdA==" },
        { type: "video/webm", data: "dGVzdA==" },
      ] }),
    }));
    assert.equal(tooManyVideos.status, 400);
    assert.match((await tooManyVideos.json()).error, /satu video/);
  } finally {
    store.updateTicketFromDashboard = original;
  }
});

test("GET /bot/logs mengembalikan array log", async () => {
  const response = await fetch(`${baseUrl}/bot/logs?limit=10`, authed());
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(Array.isArray(data.logs));
});

test("POST /bot/send menolak payload kosong", async () => {
  const response = await fetch(`${baseUrl}/bot/send`, authed({ method: "POST", body: "{}" }));
  assert.equal(response.status, 400);
});

test("rute yang tidak dikenal mengembalikan 404", async () => {
  const response = await fetch(`${baseUrl}/bot/entah`, authed());
  assert.equal(response.status, 404);
});
