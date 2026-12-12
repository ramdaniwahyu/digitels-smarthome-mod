import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  processPendingGoogleNestRequests,
  startGoogleNestDiscoveryWorker,
} from "../src/googleNestDiscoveryWorker.js";
import {
  discoverGoogleNestDevices,
  requestGoogleNestDiscovery,
} from "../src/googleNestDiscoveryClient.js";
import { normalizeCastDevices, scanGoogleCastDevices } from "../src/googleNestDiscovery.js";

test("local development scans mDNS directly while Compose uses the shared-volume worker", async () => {
  const calls = [];
  const localDevices = await discoverGoogleNestDevices({
    scan: async () => {
      calls.push("local");
      return [];
    },
    request: async () => {
      throw new Error("should not use volume mode");
    },
  });
  const composeDevices = await discoverGoogleNestDevices({
    directory: "/run/nest-discovery",
    scan: async () => {
      throw new Error("should not scan inside bridge container");
    },
    request: async (options) => {
      calls.push(options.directory);
      return [];
    },
  });

  assert.deepEqual(calls, ["local", "/run/nest-discovery"]);
  assert.deepEqual(localDevices, []);
  assert.deepEqual(composeDevices, []);
});

test("normalizeCastDevices keeps unique devices with IPv4 addresses", () => {
  assert.deepEqual(normalizeCastDevices([
    { name: "Nest Hub", address: "192.168.1.40", port: 8009 },
    { name: "Duplicate", address: "192.168.1.40", port: 8009 },
    { name: "No address", address: "" },
    { name: "IPv6", address: "fe80::1" },
  ]), [{ name: "Nest Hub", address: "192.168.1.40", port: 8009 }]);
});

test("scanGoogleCastDevices uses the Cast discovery library and normalizes results", async () => {
  const calls = [];
  const devices = await scanGoogleCastDevices({
    timeoutMs: 1200,
    notifierLoader: () => ({
      async getDevices(timeoutMs) {
        calls.push(timeoutMs);
        return [{ name: "Nest", address: "192.168.1.55" }];
      },
    }),
  });
  assert.deepEqual(calls, [1200]);
  assert.deepEqual(devices, [{ name: "Nest", address: "192.168.1.55", port: 8009 }]);
});

test("worker processes a request file and writes a matching response", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "nest-discovery-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const requestId = "a2d3e64b-1e07-4d93-8f31-b93703cb8e89";
  const requestsDirectory = path.join(directory, "requests");
  const responsesDirectory = path.join(directory, "responses");
  await fs.mkdir(requestsDirectory);
  await fs.mkdir(responsesDirectory);
  await fs.writeFile(
    path.join(requestsDirectory, `${requestId}.json`),
    JSON.stringify({ requestId }),
  );

  const processed = await processPendingGoogleNestRequests({
    directory,
    discover: async () => [{ name: "Nest", address: "192.168.1.55", port: 8009 }],
    logger: { error() {} },
  });
  const response = JSON.parse(await fs.readFile(path.join(responsesDirectory, `${requestId}.json`), "utf8"));
  assert.equal(processed, 1);
  assert.equal(response.requestId, requestId);
  assert.deepEqual(response.devices, [{ name: "Nest", address: "192.168.1.55", port: 8009 }]);
});

test("bot client discovers devices through the shared Docker volume", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "nest-discovery-client-"));
  const stop = await startGoogleNestDiscoveryWorker({
    directory,
    intervalMs: 10,
    heartbeatIntervalMs: 10,
    discover: async () => [{ name: "Nest Hub", address: "192.168.1.60", port: 8009 }],
    logger: { log() {}, error() {} },
  });
  t.after(async () => {
    await stop();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const devices = await requestGoogleNestDiscovery({
    directory,
    timeoutMs: 2000,
    pollIntervalMs: 10,
  });
  assert.deepEqual(devices, [{ name: "Nest Hub", address: "192.168.1.60", port: 8009 }]);
});

test("client surfaces discovery errors returned by the worker", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "nest-discovery-error-"));
  const stop = await startGoogleNestDiscoveryWorker({
    directory,
    intervalMs: 10,
    heartbeatIntervalMs: 10,
    discover: async () => {
      throw new Error("mDNS unavailable");
    },
    logger: { log() {}, error() {} },
  });
  t.after(async () => {
    await stop();
    await fs.rm(directory, { recursive: true, force: true });
  });

  await assert.rejects(
    requestGoogleNestDiscovery({ directory, timeoutMs: 2000, pollIntervalMs: 10 }),
    /mDNS unavailable/,
  );
});
