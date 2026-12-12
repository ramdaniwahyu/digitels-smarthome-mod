import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { scanGoogleCastDevices } from "./googleNestDiscovery.js";

async function removeIfExists(filePath) {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

export async function requestGoogleNestDiscovery({
  directory,
  timeoutMs = 15000,
  pollIntervalMs = 200,
} = {}) {
  const sharedDirectory = String(directory || "").trim();
  if (!sharedDirectory) throw new Error("Direktori bersama helper scanner belum dikonfigurasi.");

  const requestsDirectory = path.join(sharedDirectory, "requests");
  const responsesDirectory = path.join(sharedDirectory, "responses");
  await Promise.all([
    fs.mkdir(requestsDirectory, { recursive: true }),
    fs.mkdir(responsesDirectory, { recursive: true }),
  ]);

  const requestId = randomUUID();
  const requestPath = path.join(requestsDirectory, `${requestId}.json`);
  const requestTempPath = `${requestPath}.${process.pid}.tmp`;
  const responsePath = path.join(responsesDirectory, `${requestId}.json`);

  try {
    await fs.writeFile(requestTempPath, JSON.stringify({ requestId }), { flag: "wx" });
    await fs.rename(requestTempPath, requestPath);

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      let rawResponse;
      try {
        rawResponse = await fs.readFile(responsePath, "utf8");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        await delay(pollIntervalMs);
        continue;
      }

      let result;
      try {
        result = JSON.parse(rawResponse);
      } catch {
        throw new Error("Respons helper scanner Google Nest tidak valid.");
      }
      if (result.requestId !== requestId) {
        throw new Error("ID respons helper scanner tidak sesuai dengan permintaan.");
      }
      if (result.error) throw new Error(result.error);
      if (!Array.isArray(result.devices)) {
        throw new Error("Respons helper scanner tidak berisi daftar perangkat yang valid.");
      }
      return result.devices;
    }

    throw new Error("Helper scanner tidak merespons melalui volume bersama. Pastikan service nest-discovery sehat.");
  } finally {
    await Promise.all([
      removeIfExists(requestPath),
      removeIfExists(requestTempPath),
      removeIfExists(responsePath),
    ]);
  }
}

export async function discoverGoogleNestDevices({
  directory = "",
  scan = scanGoogleCastDevices,
  request = requestGoogleNestDiscovery,
} = {}) {
  const sharedDirectory = String(directory || "").trim();
  return sharedDirectory ? request({ directory: sharedDirectory }) : scan();
}
