import { createRequire } from "node:module";
import { isIP } from "node:net";
import config from "./config.js";

const require = createRequire(import.meta.url);
const MAX_ANNOUNCEMENT_LENGTH = 200;
const TICKET_TYPE_LABELS = {
  COMPLAIN: "komplain",
  MAINTENANCE: "maintenance",
  REPORT: "laporan",
};

let googleHomeNotifier;

function loadGoogleHomeNotifier() {
  if (!googleHomeNotifier) googleHomeNotifier = require("google-home-notifier");
  return googleHomeNotifier;
}

function truncateAnnouncement(text) {
  if (text.length <= MAX_ANNOUNCEMENT_LENGTH) return text;
  const truncated = text.slice(0, MAX_ANNOUNCEMENT_LENGTH - 3).replace(/[\uD800-\uDBFF]$/, "");
  return `${truncated.trimEnd()}...`;
}

export function formatTicketAnnouncement(ticket) {
  const ticketId = String(ticket?.ticket_id || "").trim();
  if (!ticketId) throw new Error("ID ticket wajib tersedia untuk pengumuman Google Nest.");

  const type = TICKET_TYPE_LABELS[String(ticket.type || "").toUpperCase()] || "ticket";
  const content = String(ticket.content || "").replace(/\s+/g, " ").trim() || "tanpa rincian";
  return truncateAnnouncement(`Tiket baru ${ticketId}. Jenis ${type}. Detail: ${content}.`);
}

export class GoogleNestNotifier {
  constructor({
    ip = config.googleNestIp,
    logger = console,
    notifierLoader = loadGoogleHomeNotifier,
  } = {}) {
    this.setIp(ip);
    this.logger = logger;
    this.notifierLoader = notifierLoader;
    this.queue = Promise.resolve();
  }

  setIp(ip) {
    const address = String(ip || "").trim();
    if (address && isIP(address) !== 4) {
      throw new Error("Alamat Google Nest harus berupa alamat IPv4 yang valid.");
    }
    this.ip = address;
  }

  announce(ticket) {
    if (!this.ip) return Promise.resolve(false);

    const task = this.queue.catch(() => {}).then(async () => {
      const notifier = this.notifierLoader();
      notifier.ip(this.ip, "id");
      await notifier.notify(formatTicketAnnouncement(ticket));
      return true;
    });

    this.queue = task.catch((error) => {
      this.logger.error?.("[google-nest] pengumuman tiket gagal:", error.message);
    });
    return task.catch(() => false);
  }
}
