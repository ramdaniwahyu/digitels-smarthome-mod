import { nowLocal } from "./commands.js";
import { downloadPhotoAttachment } from "./whatsapp.js";
import { planTicketHistory, ticketHistoryRange } from "./ticketHistory.js";

const HISTORY_LIMIT = 5000;

function serialized(message) {
  return String(message?.id?._serialized || "");
}

function safeError(error) {
  return String(error?.message || error || "Kesalahan tidak diketahui");
}

export class TicketHistoryJob {
  constructor({ whatsapp, store, now = Date.now }) {
    this.whatsapp = whatsapp;
    this.store = store;
    this.now = now;
    this.state = { status: "idle", results: [], issues: [], groups: [] };
  }

  start(input) {
    if (this.state.status === "running") throw new Error("Pemulihan ticket sedang berlangsung.");
    const { start } = ticketHistoryRange(String(input.from || ""), String(input.to || ""));
    const sourceIds = Array.isArray(input.source_group_ids) ? input.source_group_ids.map(String) : [];
    const reportId = String(input.report_group_id || "");
    const groupIds = [...sourceIds, reportId];
    if (sourceIds.length !== 3 || new Set(groupIds).size !== 4 || groupIds.some((id) => !id.endsWith("@g.us"))) {
      throw new Error("Pilih tiga grup sumber dan satu grup laporan yang berbeda.");
    }
    if (this.whatsapp.state !== "READY" || !this.whatsapp.client) {
      throw new Error("WhatsApp harus terhubung sebelum memeriksa riwayat.");
    }
    const cutoff = Math.floor(this.now() / 1000) * 1000;
    this.state = {
      status: "running",
      phase: "menjeda perubahan ticket",
      from: input.from,
      to: input.to,
      started_at: new Date().toISOString(),
      groups: [],
      results: [],
      issues: [],
    };
    this.run({ ...input, start, sourceIds, reportId, cutoff }).catch((error) => {
      this.state.status = "failed";
      this.state.error = safeError(error);
      this.state.finished_at = new Date().toISOString();
    });
    return this.state;
  }

  async run({ from, to, start, sourceIds, reportId, cutoff }) {
    let paused = false;
    try {
      await this.whatsapp.pauseForTicketHistory();
      paused = true;
      const client = this.whatsapp.client;
      const groups = await this.whatsapp.listGroups();
      const byId = new Map(groups.map((group) => [group.id, group]));
      for (const id of [...sourceIds, reportId]) {
        if (!byId.has(id)) throw new Error(`Grup ${id} tidak tersedia di sesi WhatsApp.`);
      }

      const sourceGroups = [];
      let reportMessages = [];
      for (const id of [...sourceIds, reportId]) {
        if (client !== this.whatsapp.client || this.whatsapp.state !== "READY") {
          throw new Error("Koneksi WhatsApp berubah saat membaca riwayat.");
        }
        const group = byId.get(id);
        this.state.phase = `membaca ${group.name}`;
        const chat = await client.getChatById(id);
        if (!chat?.isGroup || chat.id?._serialized !== id) throw new Error(`Grup ${group.name} tidak valid.`);
        const fetched = await chat.fetchMessages({ limit: HISTORY_LIMIT });
        const messages = fetched.filter((message) => {
          const timestamp = Number(message.timestamp) * 1000;
          return !Number.isFinite(timestamp) || timestamp <= 0 || timestamp < cutoff;
        });
        const timestamps = messages.map((message) => Number(message.timestamp) * 1000)
          .filter((timestamp) => Number.isFinite(timestamp) && timestamp > 0);
        const oldest = timestamps.length ? Math.min(...timestamps) : null;
        const covered = oldest !== null && oldest <= start;
        this.state.groups.push({
          id, name: group.name, count: messages.length, covered,
          oldest_at: oldest === null ? "" : new Date(oldest).toISOString(),
          limit_reached: fetched.length >= HISTORY_LIMIT,
        });
        if (id === reportId) {
          reportMessages = messages;
          continue;
        }
        const items = [];
        for (const message of messages) {
          const item = { message };
          if (message.fromMe && Number(message.timestamp) * 1000 >= start &&
              message.hasQuotedMsg && /\btkt\d+\b/i.test(message.body || "")) {
            try {
              const quoted = await message.getQuotedMessage();
              if (!serialized(quoted)) throw new Error("ID pesan kutipan tidak tersedia.");
              item.quoted = { id: serialized(quoted), message: quoted };
            } catch (error) {
              this.state.issues.push({
                kind: "quote_unavailable", group: group.name,
                message_id: serialized(message), detail: safeError(error),
              });
            }
          }
          items.push(item);
        }
        sourceGroups.push({ ...group, messages: items });
      }

      if (this.state.groups.some((group) => !group.covered)) {
        throw new Error("Riwayat sedikitnya satu grup belum mencapai awal tanggal. Tidak ada ticket yang dipulihkan.");
      }
      this.state.phase = "mencocokkan nomor ticket";
      const tickets = await this.store.listTicketsStrict();
      const settings = await this.store.getSettings({ strict: true });
      const plan = planTicketHistory({
        sources: sourceGroups, reportMessages, tickets, from, to, prefix: settings.prefix || "#",
      });
      this.state.issues.push(...plan.issues);
      this.state.phase = "memulihkan ticket";
      for (const entry of plan.entries) {
        if (client !== this.whatsapp.client || this.whatsapp.state !== "READY") {
          throw new Error("Koneksi WhatsApp berubah saat memulihkan ticket.");
        }
        try {
          const result = await this.applyEntry(entry, reportId);
          this.state.results.push(result);
        } catch (error) {
          this.state.results.push({
            ticket_id: entry.ticket_id, message_id: entry.message_id, action: "error",
            detail: `Periksa ticket sebelum mencoba lagi; sebagian perubahan mungkin sudah tersimpan: ${safeError(error)}`,
          });
          throw error;
        }
      }
      this.state.status = "completed";
      this.state.phase = "selesai";
      this.state.finished_at = new Date().toISOString();
    } finally {
      if (paused) this.whatsapp.resumeAfterTicketHistory();
    }
  }

  async photos(messages) {
    const photos = [];
    const ids = new Set();
    for (const message of messages) {
      if (!message) continue;
      if (!message.hasMedia) {
        if (["image", "video", "document", "album"].includes(message.type)) {
          throw new Error("Pesan lampiran ditemukan, tetapi data medianya tidak tersedia di WhatsApp.");
        }
        continue;
      }
      const id = serialized(message);
      if (!id) throw new Error("ID pesan lampiran tidak tersedia.");
      if (ids.has(id)) continue;
      ids.add(id);
      const downloaded = await downloadPhotoAttachment(message, { allowVideo: true });
      if (downloaded.error || !downloaded.photo) throw new Error(downloaded.error || "Lampiran tidak tersedia.");
      photos.push(downloaded.photo);
    }
    return photos;
  }

  async applyEntry(entry, reportGroupId) {
    const outcome = { ticket_id: entry.ticket_id, message_id: entry.message_id, action: "unchanged" };
    let existing = entry.existing;
    const done = entry.done;
    const doneAt = done ? nowLocal("Asia/Makassar", new Date(done.timestamp)) : "";
    if (existing && done && (existing.progress_updates || []).some((update) => update.message_id === serialized(done.message))) {
      outcome.detail = "Laporan selesai ini sudah tercatat; status tidak diubah.";
      return outcome;
    }
    if (existing && done && (
      !existing.updated_at || existing.updated_at > doneAt ||
      (existing.progress_updates || []).some((update) => !update.created_at || update.created_at > doneAt) ||
      ["SELESAI", "DIBATALKAN"].includes(String(existing.status || "").toUpperCase())
    )) {
      outcome.detail = "Status tidak diubah: ticket sudah selesai, dibatalkan, atau memiliki perubahan lebih baru.";
      return outcome;
    }

    let sourcePhotos = [];
    let donePhotos = [];
    try {
      if (!existing) sourcePhotos = await this.photos([entry.message, ...entry.acknowledged_media]);
      if (done) donePhotos = await this.photos([done.message]);
      if (sourcePhotos.length + donePhotos.length > 20) throw new Error("Jumlah lampiran melebihi batas 20 file.");
    } catch (error) {
      outcome.action = "needs_review";
      outcome.detail = `Lampiran tidak dapat dipulihkan: ${safeError(error)}`;
      return outcome;
    }
    if (existing && (entry.message.hasMedia || ["image", "video", "document", "album"].includes(entry.message.type) ||
        entry.acknowledged_media.length)) {
      this.state.issues.push({
        kind: "existing_media_review", ticket_id: entry.ticket_id,
        detail: "Lampiran ticket yang sudah ada perlu diperiksa agar tidak terduplikasi.",
      });
    }
    if (!existing) {
      const sender = await this.whatsapp.resolveSender(entry.message);
      existing = await this.store.createTicket({
        ticket_id: entry.ticket_id,
        type: entry.type,
        status: "BARU",
        priority: entry.priority,
        content: entry.content,
        reporter: sender.name,
        reporter_phone: sender.phone,
        group_id: entry.group_id,
        group_name: entry.group_name,
        pic: "",
        created_at: entry.created_at,
        updated_at: entry.created_at,
        resolution: "",
        closed_at: "",
        updated_by: sender.name,
        message_id: entry.message_id,
        source_sender_id: entry.source_sender_id,
        source_message: entry.source_message,
        source_recorded_at: entry.source_recorded_at,
        updates: "",
        photos: sourcePhotos,
      });
      if (!existing) throw new Error(`Ticket ${entry.ticket_id} gagal disimpan.`);
      outcome.action = "created";
    }
    if (done) {
      const sender = await this.whatsapp.resolveSender(done.message);
      const updated = await this.store.completeTicket(entry.ticket_id, {
        note: done.note,
        author: sender.name,
        author_phone: sender.phone,
        group_id: reportGroupId,
        created_at: doneAt,
        message_id: serialized(done.message),
        photos: donePhotos,
      });
      if (!updated) throw new Error(`Status ticket ${entry.ticket_id} gagal disimpan.`);
      outcome.action = outcome.action === "created" ? "created_done" : "completed";
    }
    return outcome;
  }
}
