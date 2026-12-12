import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { scanGoogleCastDevices } from "./googleNestDiscovery.js";
const REQUEST_ID_PATTERN = /^[0-9a-f-]{36}$/i;
const RESPONSE_RETENTION_MS = 10 * 60 * 1000;

async function writeJsonAtomically(filePath, value) {
  const tempPath = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(value), { flag: "w" });
  await fs.rename(tempPath, filePath);
}

async function removeExpiredResponses(responsesDirectory, now = Date.now()) {
  const entries = await fs.readdir(responsesDirectory, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const responsePath = path.join(responsesDirectory, entry.name);
    const metadata = await fs.stat(responsePath);
    if (now - metadata.mtimeMs > RESPONSE_RETENTION_MS) {
      await fs.unlink(responsePath);
    }
  }
}

export async function processPendingGoogleNestRequests({
  directory,
  discover = scanGoogleCastDevices,
  logger = console,
} = {}) {
  const requestsDirectory = path.join(directory, "requests");
  const responsesDirectory = path.join(directory, "responses");
  const entries = (await fs.readdir(requestsDirectory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .sort((first, second) => first.name.localeCompare(second.name));
  let processed = 0;

  for (const entry of entries) {
    const requestPath = path.join(requestsDirectory, entry.name);
    let request;
    try {
      request = JSON.parse(await fs.readFile(requestPath, "utf8"));
    } catch (error) {
      logger.error?.("[google-nest-discovery] request tidak valid:", error.message);
      await fs.unlink(requestPath);
      continue;
    }

    const requestId = String(request.requestId || "");
    if (!REQUEST_ID_PATTERN.test(requestId) || entry.name !== `${requestId}.json`) {
      logger.error?.("[google-nest-discovery] ID request tidak valid:", entry.name);
      await fs.unlink(requestPath);
      continue;
    }

    await fs.unlink(requestPath);
    const response = { requestId };
    try {
      response.devices = await discover();
    } catch (error) {
      response.error = error.message || String(error);
      logger.error?.("[google-nest-discovery] pemindaian gagal:", response.error);
    }
    await writeJsonAtomically(path.join(responsesDirectory, `${requestId}.json`), response);
    processed += 1;
  }

  await removeExpiredResponses(responsesDirectory);
  return processed;
}

export async function startGoogleNestDiscoveryWorker({
  directory = process.env.GOOGLE_NEST_DISCOVERY_DIR || "/run/nest-discovery",
  discover = scanGoogleCastDevices,
  logger = console,
  intervalMs = 500,
  heartbeatIntervalMs = 5000,
} = {}) {
  const requestsDirectory = path.join(directory, "requests");
  const responsesDirectory = path.join(directory, "responses");
  const heartbeatPath = path.join(directory, "worker-heartbeat");
  await Promise.all([
    fs.mkdir(requestsDirectory, { recursive: true }),
    fs.mkdir(responsesDirectory, { recursive: true }),
  ]);

  let stopped = false;
  let busy = false;
  let lastHeartbeatAt = 0;
  let activeTask = Promise.resolve();
  const tick = () => {
    if (stopped || busy) return;
    busy = true;
    activeTask = (async () => {
      const now = Date.now();
      if (now - lastHeartbeatAt >= heartbeatIntervalMs) {
        await fs.writeFile(heartbeatPath, String(now));
        lastHeartbeatAt = now;
      }
      await processPendingGoogleNestRequests({ directory, discover, logger });
    })()
      .catch((error) => logger.error?.("[google-nest-discovery] worker gagal:", error.message))
      .finally(() => {
        busy = false;
      });
  };

  tick();
  const timer = setInterval(tick, intervalMs);
  logger.log?.("[google-nest-discovery] worker siap melalui volume bersama.");

  return async () => {
    stopped = true;
    clearInterval(timer);
    await activeTask;
  };
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  startGoogleNestDiscoveryWorker().then((stop) => {
    const shutdown = () => {
      stop().then(
        () => process.exit(0),
        (error) => {
          console.error("[google-nest-discovery] shutdown gagal:", error);
          process.exit(1);
        },
      );
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
  }).catch((error) => {
    console.error("[google-nest-discovery] startup gagal:", error);
    process.exit(1);
  });
}
