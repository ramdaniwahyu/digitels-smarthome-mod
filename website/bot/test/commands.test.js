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
  const counters = {};

  return {
    tickets,
    async listTickets() {
      return [...tickets];
    },
    async findTicket(ticketId) {
      return tickets.find((item) => item.ticket_id === ticketId) || null;
    },
    async createTicket(ticket) {
      tickets.push(ticket);
      return ticket;
    },
    async updateTicket(ticketId, patch) {
      const ticket = tickets.find((item) => item.ticket_id === ticketId);
      if (!ticket) return null;
      Object.assign(ticket, patch);
      return ticket;
    },
    async nextTicketId(type) {
      const prefix = BOT_CONFIG.TICKET_PREFIX[type] || "TKT";
      counters[prefix] = (counters[prefix] || 0) + 1;
      return `${prefix}-2026-${String(counters[prefix]).padStart(4, "0")}`;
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
  assert.equal(normalizeStatus("kerja"), "DIBERJAKAN");
  assert.equal(normalizeStatus("progress"), "DIBERJAKAN");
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
  const parsed = parseMessage("#complaint AC kamar 203 tidak dingin");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.rawCommand, "complaint");
  assert.equal(parsed.content, "AC kamar 203 tidak dingin");

  assert.equal(resolveCommand("komplain").command, "complaint");
  assert.equal(resolveCommand("perbaikan").command, "maintenance");
  assert.equal(resolveCommand("laporan").command, "report");
  assert.equal(resolveCommand("rekap").command, "ringkasan");
  assert.equal(resolveCommand("help").command, "bantuan");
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

test("#complaint membuat ticket dengan status BARU", async () => {
  const repo = createRepo();
  const { replyText, result } = await dispatchCommand(
    createCtx(),
    "complaint",
    BOT_CONFIG.COMMANDS.complaint,
    "AC kamar 203 tidak dingin",
    repo,
  );

  assert.equal(result.ok, true);
  assert.equal(result.ticketId, "CMP-2026-0001");
  assert.equal(repo.tickets.length, 1);
  assert.equal(repo.tickets[0].status, "BARU");
  assert.equal(repo.tickets[0].reporter, "Budi Santoso");
  assert.equal(repo.tickets[0].reporter_phone, "628123456789");
  assert.match(replyText, /Ticket COMPLAIN tercatat/);
});

test("#maintenance dan #report memakai prefix berbeda", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "maintenance", BOT_CONFIG.COMMANDS.maintenance, "Ganti filter", repo);
  await dispatchCommand(createCtx(), "report", BOT_CONFIG.COMMANDS.report, "Stok unit 2 tinggal 3", repo);

  assert.equal(repo.tickets[0].ticket_id, "MNT-2026-0001");
  assert.equal(repo.tickets[1].ticket_id, "RPT-2026-0001");
  assert.equal(repo.tickets[1].type, "REPORT");
});

test("isi ticket kosong ditolak", async () => {
  const repo = createRepo();
  const { result, replyText } = await dispatchCommand(
    createCtx(),
    "complaint",
    BOT_CONFIG.COMMANDS.complaint,
    "   ",
    repo,
  );

  assert.equal(result.ok, false);
  assert.equal(repo.tickets.length, 0);
  assert.match(replyText, /tidak boleh kosong/);
});

test("#status menampilkan detail ticket", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "complaint", BOT_CONFIG.COMMANDS.complaint, "Lampu mati", repo);

  const { replyText, result } = await dispatchCommand(
    createCtx(),
    "status",
    BOT_CONFIG.COMMANDS.status,
    "CMP-2026-0001",
    repo,
  );

  assert.equal(result.status, "BARU");
  assert.match(replyText, /CMP-2026-0001/);
  assert.match(replyText, /Lampu mati/);
});

test("transisi status dijaga", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "complaint", BOT_CONFIG.COMMANDS.complaint, "Lampu mati", repo);

  const ok = await dispatchCommand(
    createCtx(),
    "status",
    BOT_CONFIG.COMMANDS.status,
    "CMP-2026-0001 DIBERJAKAN",
    repo,
  );
  assert.equal(ok.result.status, "DIBERJAKAN");
  assert.equal(repo.tickets[0].status, "DIBERJAKAN");

  const invalid = await dispatchCommand(
    createCtx(),
    "status",
    BOT_CONFIG.COMMANDS.status,
    "CMP-2026-0001 BARU",
    repo,
  );
  assert.equal(invalid.result.ok, false);
  assert.match(invalid.replyText, /tidak bisa diubah/);
  assert.equal(repo.tickets[0].status, "DIBERJAKAN");
});

test("#tutup menutup ticket dan mengisi waktu tutup", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "complaint", BOT_CONFIG.COMMANDS.complaint, "AC rusak", repo);

  const { result } = await dispatchCommand(
    createCtx(),
    "tutup",
    BOT_CONFIG.COMMANDS.tutup,
    "CMP-2026-0001 Kompresor diganti",
    repo,
  );

  assert.equal(result.status, "SELESAI");
  assert.equal(repo.tickets[0].status, "SELESAI");
  assert.equal(repo.tickets[0].resolution, "Kompresor diganti");
  assert.ok(repo.tickets[0].closed_at);
});

test("#batal membatalkan ticket", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "complaint", BOT_CONFIG.COMMANDS.complaint, "AC rusak", repo);

  const { result } = await dispatchCommand(
    createCtx(),
    "batal",
    BOT_CONFIG.COMMANDS.batal,
    "CMP-2026-0001 Tamu pindah kamar",
    repo,
  );

  assert.equal(result.status, "DIBATALKAN");
  assert.equal(repo.tickets[0].status, "DIBATALKAN");
});

test("#pic menetapkan PIC", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "complaint", BOT_CONFIG.COMMANDS.complaint, "Lampu mati", repo);

  const { result } = await dispatchCommand(
    createCtx(),
    "pic",
    BOT_CONFIG.COMMANDS.pic,
    "CMP-2026-0001 Budi Santoso",
    repo,
  );

  assert.equal(result.pic, "Budi Santoso");
  assert.equal(repo.tickets[0].pic, "Budi Santoso");
});

test("#pic tanpa nama ditolak", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "complaint", BOT_CONFIG.COMMANDS.complaint, "Lampu mati", repo);

  const { result } = await dispatchCommand(
    createCtx(),
    "pic",
    BOT_CONFIG.COMMANDS.pic,
    "CMP-2026-0001",
    repo,
  );

  assert.equal(result.ok, false);
  assert.equal(repo.tickets[0].pic, "");
});

test("#list menampilkan 10 ticket terbaru", async () => {
  const repo = createRepo();
  for (let index = 0; index < 12; index += 1) {
    await dispatchCommand(
      createCtx(),
      "complaint",
      BOT_CONFIG.COMMANDS.complaint,
      `Masalah nomor ${index}`,
      repo,
    );
  }

  const { replyText } = await dispatchCommand(
    createCtx(),
    "list",
    BOT_CONFIG.COMMANDS.list,
    "",
    repo,
  );

  assert.match(replyText, /10\/12/);
  assert.equal((replyText.match(/CMP-/g) || []).length, 10);
});

test("#list bisa disaring per status", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "complaint", BOT_CONFIG.COMMANDS.complaint, "Satu", repo);
  await dispatchCommand(createCtx(), "complaint", BOT_CONFIG.COMMANDS.complaint, "Dua", repo);
  await dispatchCommand(
    createCtx(),
    "status",
    BOT_CONFIG.COMMANDS.status,
    "CMP-2026-0001 SELESAI",
    repo,
  );

  const { replyText } = await dispatchCommand(
    createCtx(),
    "list",
    BOT_CONFIG.COMMANDS.list,
    "SELESAI",
    repo,
  );

  assert.match(replyText, /1\/1/);
  assert.match(replyText, /CMP-2026-0001/);
});

test("#ringkasan menampilkan statistik", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "complaint", BOT_CONFIG.COMMANDS.complaint, "Satu", repo);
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
  assert.match(replyText, /#complaint/);
});

test("perintah tidak dikenal mengembalikan bantuan", async () => {
  const repo = createRepo();
  const { result } = await dispatchCommand(createCtx(), "entah", null, "isi", repo);
  assert.equal(result.ok, false);
});

test("computeStats menghitung per status, tipe, dan open", async () => {
  const repo = createRepo();
  await dispatchCommand(createCtx(), "complaint", BOT_CONFIG.COMMANDS.complaint, "Satu", repo);
  await dispatchCommand(createCtx(), "maintenance", BOT_CONFIG.COMMANDS.maintenance, "Dua", repo);
  await dispatchCommand(
    createCtx(),
    "tutup",
    BOT_CONFIG.COMMANDS.tutup,
    "CMP-2026-0001 Selesai",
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
  await dispatchCommand(createCtx(), "complaint", BOT_CONFIG.COMMANDS.complaint, "AC bocor", repo);
  const text = summaryText(await repo.listTickets());
  assert.match(text, /Ringkasan Engineering/);
  assert.match(text, /AC bocor/);
});
