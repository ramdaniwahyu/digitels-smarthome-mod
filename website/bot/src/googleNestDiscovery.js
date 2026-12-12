import { isIP } from "node:net";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function loadGoogleHomeNotifier() {
  return require("google-home-notifier");
}

export function normalizeCastDevices(devices) {
  if (!Array.isArray(devices)) throw new Error("Discovery Google Cast mengembalikan data yang tidak valid.");
  const byAddress = new Map();
  for (const device of devices) {
    const name = String(device?.name || "").trim();
    const address = String(device?.address || "").trim();
    if (!name || isIP(address) !== 4 || byAddress.has(address)) continue;
    const port = Number(device.port);
    byAddress.set(address, {
      name,
      address,
      port: Number.isInteger(port) && port > 0 ? port : 8009,
    });
  }
  return [...byAddress.values()].sort((first, second) => first.name.localeCompare(second.name));
}

export async function scanGoogleCastDevices({
  notifierLoader = loadGoogleHomeNotifier,
  timeoutMs = 5000,
} = {}) {
  const notifier = notifierLoader();
  const devices = await notifier.getDevices(timeoutMs);
  return normalizeCastDevices(devices);
}
