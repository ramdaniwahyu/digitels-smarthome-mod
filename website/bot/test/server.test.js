import test from "node:test";
import assert from "node:assert/strict";

process.env.BOT_SERVICE_TOKEN = "token-uji";
process.env.BOT_AUTO_START = "false";

const { server } = await import("../src/server.js");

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
