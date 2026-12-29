import assert from "node:assert/strict";
import test from "node:test";
import PocketBase from "pocketbase";

import { configurePocketBaseAuth } from "../backend/pocketbase-auth.js";
import { MaterialsBackend } from "../backend/features/materials.js";
import { SmartHomeBackend } from "../backend/smarthome.js";

const logger = { info() {}, error() {} };
const record = { id: "admin", collectionId: "superusers", collectionName: "_superusers" };

function token(exp, marker) {
  const payload = Buffer.from(JSON.stringify({ exp, marker })).toString("base64url");
  return `e30.${payload}.signature`;
}

function clientWithFetch(fetch) {
  const pb = new PocketBase("http://pocketbase.test");
  pb.beforeSend = (url, options) => ({ url, options: { ...options, fetch } });
  configurePocketBaseAuth(pb, { email: "admin@example.test", password: "example", collection: "_superusers", logger });
  return pb;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

test("expired session is renewed once for concurrent material requests without restarting", async () => {
  let logins = 0;
  const fresh = token(Math.floor(Date.now() / 1000) + 3600, "fresh");
  const pb = clientWithFetch(async (url, options) => {
    if (url.includes("/auth-with-password")) {
      logins += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return json({ token: fresh, record });
    }
    assert.equal(options.headers.Authorization, fresh);
    return json({ page: 1, totalPages: 1, items: [] });
  });
  pb.authStore.save(token(Math.floor(Date.now() / 1000) - 60, "expired"), record);
  const materials = new MaterialsBackend({ pb });

  assert.deepEqual(await Promise.all([materials.list(), materials.list()]), [[], []]);
  assert.equal(logins, 1);
});

test("server-rejected token is renewed once and multipart write is retried intact", async () => {
  let logins = 0;
  let writes = 0;
  const old = token(Math.floor(Date.now() / 1000) + 3600, "revoked");
  const fresh = token(Math.floor(Date.now() / 1000) + 3600, "replacement");
  const pb = clientWithFetch(async (url, options) => {
    if (url.includes("/auth-with-password")) {
      logins += 1;
      return json({ token: fresh, record });
    }
    writes += 1;
    assert.equal(options.body.get("name"), "Bukti");
    if (options.headers.Authorization === old) return json({ message: "Forbidden" }, 403);
    assert.equal(options.headers.Authorization, fresh);
    return json({ id: "saved" });
  });
  pb.authStore.save(old, record);
  const body = new FormData();
  body.append("name", "Bukti");
  assert.equal((await pb.collection("test").create(body)).id, "saved");
  assert.equal(writes, 2);
  assert.equal(logins, 1);
});

test("concurrent 401 responses share one recovery and all requests succeed", async () => {
  let logins = 0;
  let rejected = 0;
  let release;
  const allRejected = new Promise((resolve) => { release = resolve; });
  const old = token(Math.floor(Date.now() / 1000) + 3600, "revoked");
  const fresh = token(Math.floor(Date.now() / 1000) + 3600, "replacement");
  const pb = clientWithFetch(async (url, options) => {
    if (url.includes("/auth-with-password")) {
      logins += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return json({ token: fresh, record });
    }
    if (options.headers.Authorization === old) {
      rejected += 1;
      if (rejected === 3) release();
      await allRejected;
      return json({ message: "Unauthorized" }, 401);
    }
    assert.equal(options.headers.Authorization, fresh);
    return json({ page: 1, totalPages: 1, items: [] });
  });
  pb.authStore.save(old, record);
  const results = await Promise.all(Array.from({ length: 3 }, () => pb.collection("materials").getList()));
  assert.equal(results.length, 3);
  assert.equal(logins, 1);
});

test("permission failures remain visible without repeated login storms", async () => {
  let logins = 0;
  const fresh = token(Math.floor(Date.now() / 1000) + 3600, "valid");
  const pb = clientWithFetch(async (url) => {
    if (url.includes("/auth-with-password")) {
      logins += 1;
      return json({ token: fresh, record });
    }
    return json({ message: "Forbidden" }, 403);
  });
  pb.authStore.save(fresh, record);
  await assert.rejects(pb.collection("locked").getList(), (error) => error.status === 403);
  await assert.rejects(pb.collection("locked").getList(), (error) => error.status === 403);
  assert.equal(logins, 1);
});

test("login failures do not lock out later recovery", async () => {
  let available = false;
  const fresh = token(Math.floor(Date.now() / 1000) + 3600, "fresh");
  const pb = clientWithFetch(async (url) => {
    if (url.includes("/auth-with-password")) {
      return available ? json({ token: fresh, record }) : json({ message: "Unavailable" }, 503);
    }
    return json({ page: 1, totalPages: 1, items: [] });
  });
  await assert.rejects(pb.collection("materials").getList(), (error) => error.status === 503);
  available = true;
  assert.deepEqual((await pb.collection("materials").getList()).items, []);
});

test("collection setup does not create a collection when access fails", async () => {
  const app = new SmartHomeBackend();
  let created = false;
  app.pb = { collections: {
    async getOne() { throw Object.assign(new Error("Forbidden"), { status: 403 }); },
    async create() { created = true; },
  } };
  await assert.rejects(app.ensurePocketBaseCollection("materials", []), /Forbidden/);
  assert.equal(created, false);
});
