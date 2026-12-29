import test from "node:test";
import assert from "node:assert/strict";

import {
  BOT_CONFIG,
  cleanText,
  computeStats,
  dispatchCommand,
  helpText,
  normalizeStatus,
  parseMessage,
  parsePriority,
  resolveCommand,
  shortText,
  summaryText,
} from "../src/commands.js";

/** Repository in-memory untuk pengujian. */
function createRepo() {
  const tickets = [];
  let counter = 0;

  return {
    tickets,
    async listTickets() {
      return [...tickets];
    },
    async findTicket(ticketId) {
      return tickets.find((item) => item.ticket_id === ticketId) || null;
    },
    async findDuplicateTicket() {
      return null;
    },
    async createTicket(ticket) {
      ticket.progress_updates = ticket.progress_updates || [];
      tickets.push(ticket);
      return ticket;
    },
    async createTicketUpdate(ticketId, input) {
      const ticket = tickets.find((item) => item.ticket_id === ticketId);
      if (!ticket) return null;
      const update = {
        id: `progress-${ticket.progress_updates.length + 1}`,
        ...input,
      };
      ticket.progress_updates.push(update);
      ticket.updated_at = input.created_at;
      ticket.updated_by = input.author;
      return ticket;
    },
    async updateTicket(ticketId, patch) {
      const ticket = tickets.find((item) => item.ticket_id === ticketId);
      if (!ticket) return null;
      Object.assign(ticket, patch);
      return ticket;
    },
    async completeTicket(ticketId, input) {
      const ticket = tickets.find((item) => item.ticket_id === ticketId);
      if (!ticket) return null;
      const update = {
        id: `completion-${ticket.progress_updates.length + 1}`,
        kind: "completion",
        note: input.note || "Pekerjaan diselesaikan",
        ...input,
      };
      ticket.progress_updates.push(update);
      ticket.photos = [...(ticket.photos || []), ...(input.photos || [])];
      ticket.status = "SELESAI";
      ticket.closed_at = input.created_at;
      ticket.updated_at = input.created_at;
      ticket.updated_by = input.author;
      if (input.note) ticket.resolution = input.note;
      return ticket;
    },
    async nextTicketId() {
      counter += 1;
      return `${BOT_CONFIG.TICKET_ID_PREFIX}122026${counter}`;
    },
  };
}

function createCtx(overrides = {}) {
  return {
    chatId: "120363@g.us",
    groupId: "120363@g.us",
    sender: "Budi Santoso",
    phone: "628123456789",
    messageId: "msg-1",
    timezone: "Asia/Makassar",
    ...overrides,
  };
}

test("normalizeStatus mengenali alias Indonesia dan Inggris", () => {
  assert.equal(normalizeStatus("baru"), "BARU");
  assert.equal(normalizeStatus("dikerjakan"), "DIKERJAKAN");
  assert.equal(normalizeStatus("diberjakan"), "DIKERJAKAN");
  assert.equal(normalizeStatus("kerja"), "DIKERJAKAN");
  assert.equal(normalizeStatus("progress"), "DIKERJAKAN");
  assert.equal(normalizeStatus("waiting"), "MENUNGGU");
  assert.equal(normalizeStatus("done"), "SELESAI");
  assert.equal(normalizeStatus("batal"), "DIBATALKAN");
  assert.equal(normalizeStatus("cancel"), "DIBATALKAN");
  assert.equal(normalizeStatus("entah"), "");
});

test("parsePriority membaca tag prioritas", () => {
  assert.deepEqual(parsePriority("AC tidak dingin"), {
    priority: "NORMAL",
    content: "AC tidak dingin",
  });
  assert.deepEqual(parsePriority("[tinggi] Air panas tidak keluar"), {
    priority: "TINGGI",
    content: "Air panas tidak keluar",
  });
  assert.deepEqual(parsePriority("[rendah] Ganti filter"), {
    priority: "RENDAH",
    content: "Ganti filter",
  });
});

test("parseMessage dan resolveCommand menangani alias perintah", () => {
  const parsed = parseMessage("#ticket AC kamar 203 tidak dingin");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.prefix, "#");
  assert.equal(parsed.rawCommand, "ticket");
  assert.equal(parsed.content, "AC kamar 203 tidak dingin");

  const slashParsed = parseMessage("/tiket Air panas tidak menyala");
  assert.equal(slashParsed.ok, true);
  assert.equal(slashParsed.prefix, "/");
  assert.equal(slashParsed.rawCommand, "tiket");
  assert.equal(slashParsed.content, "Air panas tidak menyala");

  assert.equal(resolveCommand("ticket").command, "ticket");
  assert.equal(resolveCommand("tiket").command, "ticket");
  assert.equal(resolveCommand("done").command, "done");
  assert.equal(resolveCommand("selesai").command, "done");
  assert.equal(resolveCommand("tutup").command, "");
  assert.equal(resolveCommand("update").command, "update");
  assert.equal(resolveCommand("help").command, "bantuan");
  assert.equal(resolveCommand("complaint").command, "");
  assert.equal(resolveCommand("perbaikan").command, "maintenance");
  assert.equal(resolveCommand("laporan").command, "report");
  assert.equal(resolveCommand("rekap").command, "ringkasan");
  assert.equal(resolveCommand("entah").command, "");
});

test("parseMessage menolak pesan tanpa prefix", () => {
  assert.equal(parseMessage("halo semua").ok, false);
});

test("cleanText dan shortText membatasi panjang", () => {
  assert.equal(cleanText("  halo   dunia  "), "halo dunia");
  assert.equal(shortText("abcdefghij", 5), "ab...");
  assert.equal(cleanText("x".repeat(20), 10).length, 10);
});

test("#ticket dan #tiket membuat ticket dengan status BARU", async () => {
  const repo = createRepo();
  const { replyText, result } = await dispatchCommand(
    createCtx({ groupName: "WRART Engineering Team" }),
    "ticket",
    BOT_CONFIG.COMMANDS.ticket,
    "AC kamar 203 tidak dingin",
    repo,
  );

  assert.equal(result.ok, true);
  assert.equal(result.ticketId, "tkt1220261");
  assert.equal(repo.tickets.length, 1);
  assert.equal(repo.tickets[0].status, "BARU");
  assert.equal(repo.tickets[0].reporter, "Budi Santoso");
  assert.equal(repo.tickets[0].reporter_phone, "628123456789");
  assert.equal(repo.tickets[0].group_name, "WRART Engineering Team");
  assert.match(replyText, /Ticket tercatat/);
  assert.match(replyText, /tkt1220261/);
});

test("#maintenance dan #report memakai urutan ID ticket yang sama", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "maintenance", BOT_CONFIG.COMMANDS.maintenance, "Ganti filter", repo);
  await dispatchCommand(createCtx(), "report", BOT_CONFIG.COMMANDS.report, "Stok unit 2 tinggal 3", repo);

  assert.equal(repo.tickets[0].ticket_id, "tkt1220261");
  assert.equal(repo.tickets[1].ticket_id, "tkt1220262");
  assert.equal(repo.tickets[1].type, "REPORT");
});

test("isi ticket kosong ditolak", async () => {
  const repo = createRepo();
  const { result, replyText } = await dispatchCommand(
    createCtx(),
    "ticket",
    BOT_CONFIG.COMMANDS.ticket,
    "   ",
    repo,
  );

  assert.equal(result.ok, false);
  assert.equal(repo.tickets.length, 0);
  assert.match(replyText, /tidak boleh kosong/);
});

test("#status menampilkan detail ticket", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "Lampu mati", repo);

  const { replyText, result } = await dispatchCommand(
    createCtx(),
    "status",
    BOT_CONFIG.COMMANDS.status,
    "tkt1220261",
    repo,
  );

  assert.equal(result.status, "BARU");
  assert.match(replyText, /tkt1220261/);
  assert.match(replyText, /Lampu mati/);
});

test("#update menambahkan catatan dan foto progress tanpa mengganti isi ticket", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "AC kamar 203 tidak dingin", repo);
  const photo = { data: Buffer.from([0xff, 0xd8, 0xff]), mimeType: "image/jpeg" };

  const { replyText, result } = await dispatchCommand(
    createCtx({ photos: [photo] }),
    "update",
    BOT_CONFIG.COMMANDS.update,
    "tkt1220261 Teknisi sedang memeriksa kompresor",
    repo,
  );

  assert.equal(result.ok, true);
  assert.equal(repo.tickets[0].content, "AC kamar 203 tidak dingin");
  assert.equal(repo.tickets[0].updates, "");
  assert.equal(repo.tickets[0].progress_updates.length, 1);
  assert.match(repo.tickets[0].progress_updates[0].note, /Teknisi sedang memeriksa kompresor/);
  assert.deepEqual(repo.tickets[0].progress_updates[0].photos, [photo]);
  assert.equal(result.photoCount, 1);
  assert.match(replyText, /Dokumentasi: 1 foto/);
  assert.match(replyText, /Update ticket \*tkt1220261\* dicatat/);

  const status = await dispatchCommand(
    createCtx(),
    "status",
    BOT_CONFIG.COMMANDS.status,
    "tkt1220261",
    repo,
  );
  assert.match(status.replyText, /Teknisi sedang memeriksa kompresor/);
  assert.match(status.replyText, /Dokumentasi: 1 foto/);
});

test("transisi status dijaga", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "Lampu mati", repo);

  const ok = await dispatchCommand(
    createCtx(),
    "status",
    BOT_CONFIG.COMMANDS.status,
    "tkt1220261 DIKERJAKAN",
    repo,
  );
  assert.equal(ok.result.status, "DIKERJAKAN");
  assert.equal(repo.tickets[0].status, "DIKERJAKAN");

  const invalid = await dispatchCommand(
    createCtx(),
    "status",
    BOT_CONFIG.COMMANDS.status,
    "tkt1220261 BARU",
    repo,
  );
  assert.equal(invalid.result.ok, false);
  assert.match(invalid.replyText, /tidak bisa diubah/);
  assert.equal(repo.tickets[0].status, "DIKERJAKAN");
});

test("#selesai tetap menjadi alias #done", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "AC rusak", repo);

  const { command, def } = resolveCommand("selesai");
  const { result } = await dispatchCommand(createCtx(), command, def, "tkt1220261 Kompresor diganti", repo);

  assert.equal(result.status, "SELESAI");
  assert.equal(repo.tickets[0].status, "SELESAI");
  assert.equal(repo.tickets[0].resolution, "Kompresor diganti");
  assert.ok(repo.tickets[0].closed_at);
});

test("#done menyelesaikan ticket dan mencatat resolusi", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "AC rusak", repo);

  const { command, def } = resolveCommand("done");
  const { result } = await dispatchCommand(createCtx(), command, def, "tkt1220261 Kompresor diganti", repo);

  assert.equal(result.status, "SELESAI");
  assert.equal(repo.tickets[0].status, "SELESAI");
  assert.equal(repo.tickets[0].resolution, "Kompresor diganti");
  assert.ok(repo.tickets[0].closed_at);
});

test("#done menyimpan foto sebagai dokumentasi penyelesaian", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "AC rusak", repo);
  const photo = { data: Buffer.from([0xff, 0xd8, 0xff]), mimeType: "image/jpeg" };
  const { command, def } = resolveCommand("done");

  const { replyText, result } = await dispatchCommand(
    createCtx({ photos: [photo] }),
    command,
    def,
    "tkt1220261 Kompresor diganti",
    repo,
  );

  assert.equal(result.status, "SELESAI");
  assert.equal(result.photoCount, 1);
  assert.equal(repo.tickets[0].status, "SELESAI");
  assert.equal(repo.tickets[0].resolution, "Kompresor diganti");
  assert.equal(repo.tickets[0].progress_updates[0].kind, "completion");
  assert.equal(repo.tickets[0].progress_updates[0].note, "Kompresor diganti");
  assert.deepEqual(repo.tickets[0].progress_updates[0].photos, [photo]);
  assert.match(replyText, /Dokumentasi penyelesaian: 1 foto/);
});

test("#batal membatalkan ticket", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "AC rusak", repo);

  const { result } = await dispatchCommand(
    createCtx(),
    "batal",
    BOT_CONFIG.COMMANDS.batal,
    "tkt1220261 Tamu pindah kamar",
    repo,
  );

  assert.equal(result.status, "DIBATALKAN");
  assert.equal(repo.tickets[0].status, "DIBATALKAN");
});

test("#pic menetapkan PIC", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "Lampu mati", repo);

  const { result } = await dispatchCommand(
    createCtx(),
    "pic",
    BOT_CONFIG.COMMANDS.pic,
    "tkt1220261 Budi Santoso",
    repo,
  );

  assert.equal(result.pic, "Budi Santoso");
  assert.equal(repo.tickets[0].pic, "Budi Santoso");
});

test("#pic tanpa nama ditolak", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "Lampu mati", repo);

  const { result } = await dispatchCommand(
    createCtx(),
    "pic",
    BOT_CONFIG.COMMANDS.pic,
    "tkt1220261",
    repo,
  );

  assert.equal(result.ok, false);
  assert.equal(repo.tickets[0].pic, "");
});

test("#list menampilkan semua ticket terbuka dan mengecualikan ticket tertutup", async () => {
  const repo = createRepo();
  for (let index = 0; index < 15; index += 1) {
    await dispatchCommand(
      createCtx(),
      "ticket",
      BOT_CONFIG.COMMANDS.ticket,
      `Masalah nomor ${index}`,
      repo,
    );
  }
  repo.tickets[0].status = "SELESAI";
  repo.tickets[1].status = "DIBATALKAN";
  repo.tickets[2].status = "DIBERJAKAN";
  repo.tickets[3].status = "MENUNGGU";

  const { replyText } = await dispatchCommand(
    createCtx(),
    "list",
    BOT_CONFIG.COMMANDS.list,
    "",
    repo,
  );

  assert.match(replyText, /Semua ticket terbuka \(13\)/);
  assert.equal((replyText.match(/tkt122026/g) || []).length, 13);
  assert.doesNotMatch(replyText, /tkt1220261\b/);
  assert.doesNotMatch(replyText, /tkt1220262\b/);
  assert.match(replyText, /tkt1220263\*[\s\S]*?Status: DIKERJAKAN/);
  assert.match(replyText, /tkt1220264\*[\s\S]*?Status: MENUNGGU/);
  assert.match(replyText, /Isi: Masalah nomor 2/);
  assert.match(replyText, /Prioritas: NORMAL/);
  assert.match(replyText, /PIC: Belum ditentukan/);
});

test("#list bisa disaring per status", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "Satu", repo);
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "Dua", repo);
  await dispatchCommand(
    createCtx(),
    "status",
    BOT_CONFIG.COMMANDS.status,
    "tkt1220261 SELESAI",
    repo,
  );

  const { replyText } = await dispatchCommand(
    createCtx(),
    "list",
    BOT_CONFIG.COMMANDS.list,
    "BARU",
    repo,
  );

  assert.match(replyText, /Ticket berstatus BARU \(1\)/);
  assert.match(replyText, /tkt1220262/);
  assert.doesNotMatch(replyText, /tkt1220261\b/);
});

test("#list menolak status tertutup dan status yang tidak dikenal", async () => {
  const repo = createRepo();
  for (const status of ["SELESAI", "DIBATALKAN", "keliru"]) {
    const result = await dispatchCommand(createCtx(), "list", BOT_CONFIG.COMMANDS.list, status, repo);
    assert.equal(result.result.ok, false);
    assert.match(result.replyText, /BARU.*DIKERJAKAN.*MENUNGGU/);
  }
});

test("#ringkasan menampilkan statistik", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "Satu", repo);
  await dispatchCommand(createCtx(), "maintenance", BOT_CONFIG.COMMANDS.maintenance, "Dua", repo);

  const { replyText } = await dispatchCommand(
    createCtx(),
    "ringkasan",
    BOT_CONFIG.COMMANDS.ringkasan,
    "",
    repo,
  );

  assert.match(replyText, /Total ticket : 2/);
  assert.match(replyText, /Komplain {5}: 1/);
  assert.match(replyText, /Maintenance {2}: 1/);
});

test("#bantuan menampilkan daftar perintah", async () => {
  const repo = createRepo();
  const { replyText } = await dispatchCommand(
    createCtx(),
    "bantuan",
    BOT_CONFIG.COMMANDS.bantuan,
    "",
    repo,
  );

  assert.equal(replyText, helpText());
  assert.match(replyText, /#ticket/);
  assert.match(replyText, /#done <ID>/);
  assert.match(replyText, /#update <ID>/);
  assert.match(replyText, /#help/);
});

test("perintah tidak dikenal mengembalikan bantuan", async () => {
  const repo = createRepo();
  const { result } = await dispatchCommand(createCtx(), "entah", null, "isi", repo);
  assert.equal(result.ok, false);
});

test("computeStats menghitung per status, tipe, dan open", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "Satu", repo);
  await dispatchCommand(createCtx(), "maintenance", BOT_CONFIG.COMMANDS.maintenance, "Dua", repo);
  await dispatchCommand(
    createCtx(),
    "done",
    BOT_CONFIG.COMMANDS.done,
    "tkt1220261 Selesai",
    repo,
  );

  const stats = computeStats(await repo.listTickets());
  assert.equal(stats.total, 2);
  assert.equal(stats.byStatus.SELESAI, 1);
  assert.equal(stats.byStatus.BARU, 1);
  assert.equal(stats.byType.COMPLAIN, 1);
  assert.equal(stats.byType.MAINTENANCE, 1);
  assert.equal(stats.open, 1);
});

test("summaryText menyertakan daftar ticket hari ini", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "ticket", BOT_CONFIG.COMMANDS.ticket, "AC bocor", repo);
  const text = summaryText(await repo.listTickets());
  assert.match(text, /Ringkasan Engineering/);
  assert.match(text, /AC bocor/);
});

test("perintah material: tambah, pakai, dan daftar stok", async () => {
  const materials = [];
  const repo = {
    async listMaterials() { return materials.map((item) => ({ ...item })); },
    async createMaterial(item) { materials.push(item); },
    async updateMaterial(itemId, patch) { Object.assign(materials.find((item) => item.item_id === itemId), patch); },
  };
  const run = (command, content) => dispatchCommand(createCtx(), command, BOT_CONFIG.COMMANDS[command], content, repo);

  assert.equal(resolveCommand("usematerial").command, "usematerial");
  let reply = await run("addmaterial", "lampu led 12 watt 20");
  assert.match(reply.replyText, /ID: M001/);
  await run("addmaterial", "kabel nya 1,5 mm 5");
  assert.equal(materials[1].item_id, "M002");
  assert.equal((await run("addmaterial", "LAMPU LED 12 WATT 3")).result.ok, false);
  assert.equal((await run("addmaterial", "tanpa jumlah")).result.ok, false);

  reply = await run("usematerial", "m1 2 2 1 kamar 203");
  assert.equal(reply.result.ok, true);
  assert.match(reply.replyText, /Lokasi: kamar 203/);
  assert.equal(materials[0].stock, 18);
  assert.equal(materials[0].used, 2);
  assert.equal(materials[1].stock, 4);

  reply = await run("usematerial", "m1 1");
  assert.equal(reply.result.ok, false);
  assert.match(reply.replyText, /Lokasi/);
  assert.equal(materials[0].stock, 18);

  reply = await run("usematerial", "M001 1 M002 99 lobi");
  assert.equal(reply.result.ok, false);
  assert.equal(materials[0].stock, 18);
  assert.equal((await run("usematerial", "M009 1 lobi")).result.ok, false);
  assert.equal((await run("usematerial", "M001")).result.ok, false);

  reply = await run("material", "kabel");
  assert.match(reply.replyText, /M002 \| kabel nya 1,5 mm \| 4/);
  assert.doesNotMatch(reply.replyText, /M001/);
});
