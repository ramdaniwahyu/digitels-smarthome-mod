import test from "node:test";
import assert from "node:assert/strict";

import { WhatsAppService, WHATSAPP_STATES } from "../src/whatsapp.js";
import { nowInTimezone } from "../src/commands.js";

function createStore(settings = {}) {
  const tickets = [];
  const logs = [];
  let counter = 0;
  return {
    tickets,
    logs,
    async getSettings() {
      return {
        enabled: true,
        groupOnly: true,
        prefix: "#",
        mentionSender: true,
        reportGroupId: "",
        dailySummaryEnabled: false,
        dailySummaryHour: 18,
        dailySummaryMinute: 0,
        autoReplyEnabled: false,
        autoReplyText: "",
        ...settings,
      };
    },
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
      counter += 1;
      return `${type}-2026-${String(counter).padStart(4, "0")}`;
    },
    async appendLog(entry) {
      logs.push(entry);
      return entry;
    },
  };
}

function createMessage(body, overrides = {}) {
  return {
    body,
    from: "120363@g.us",
    author: "628123@c.us",
    fromMe: false,
    isGroup: true,
    id: { _serialized: `id-${Math.random()}` },
    getChat: async () => ({ participants: [] }),
    getContact: async () => ({ pushname: "Budi Santoso" }),
    ...overrides,
  };
}

function createService(settings = {}) {
  const store = createStore(settings);
  const service = new WhatsAppService({ store, logger: { log() {}, warn() {}, error() {} } });
  const sent = [];
  service.sendMessage = async (chatId, text) => {
    sent.push({ chatId, text });
    return { ok: true };
  };
  return { service, store, sent };
}

test("pesan perintah membuat ticket dan membalas grup", async () => {
  const { service, store, sent } = createService();

  await service.handleMessage(createMessage("#complaint AC kamar 203 tidak dingin"));

  assert.equal(store.tickets.length, 1);
  assert.equal(store.tickets[0].type, "COMPLAIN");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "120363@g.us");
  assert.match(sent[0].text, /Ticket COMPLAIN tercatat/);
  assert.match(sent[0].text, /^@628123 /);
  assert.equal(store.logs.length, 1);
  assert.equal(store.logs[0].command, "#complaint");
});

test("pesan di luar grup diabaikan saat groupOnly aktif", async () => {
  const { service, store, sent } = createService();

  await service.handleMessage(createMessage("#complaint AC rusak", { from: "628123@c.us", isGroup: false }));

  assert.equal(store.tickets.length, 0);
  assert.equal(sent.length, 0);
});

test("pesan di luar grup diproses saat groupOnly nonaktif", async () => {
  const { service, store } = createService({ groupOnly: false });

  await service.handleMessage(createMessage("#complaint AC rusak", { from: "628123@c.us", isGroup: false }));

  assert.equal(store.tickets.length, 1);
});

test("pesan tanpa perintah memicu auto reply saat diaktifkan", async () => {
  const { service, sent } = createService({
    autoReplyEnabled: true,
    autoReplyText: "Ketik #bantuan untuk melihat perintah.",
  });

  await service.handleMessage(createMessage("halo semua"));

  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, "Ketik #bantuan untuk melihat perintah.");
});

test("pesan tanpa perintah tidak memicu apa-apa saat auto reply nonaktif", async () => {
  const { service, sent } = createService();

  await service.handleMessage(createMessage("halo semua"));

  assert.equal(sent.length, 0);
});

test("perintah tidak dikenal dijawab dengan bantuan", async () => {
  const { service, sent } = createService();

  await service.handleMessage(createMessage("#entah apa"));

  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /tidak dikenal/);
});

test("pesan duplikat diabaikan", async () => {
  const { service, store } = createService();
  const message = createMessage("#complaint Lampu mati");
  message.id = { _serialized: "id-tetap" };

  await service.handleMessage(message);
  await service.handleMessage(message);

  assert.equal(store.tickets.length, 1);
});

test("prefix kustom dipakai saat parsing perintah", async () => {
  const { service, store } = createService({ prefix: "/ticket" });

  await service.handleMessage(createMessage("/ticket complaint Pintu rusak"));

  assert.equal(store.tickets.length, 1);
  assert.equal(store.tickets[0].type, "COMPLAIN");
});

test("ringkasan harian dikirim pada jam yang ditentukan", async () => {
  const local = nowInTimezone(new Date());
  const { service, sent } = createService({
    dailySummaryEnabled: true,
    dailySummaryHour: local.hour,
    dailySummaryMinute: local.minute,
    reportGroupId: "120363@g.us",
  });
  service.state = WHATSAPP_STATES.READY;

  await service.sendDailySummaryIfDue();

  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Ringkasan Engineering Harian/);

  // Tidak dikirim dua kali pada hari yang sama.
  await service.sendDailySummaryIfDue();
  assert.equal(sent.length, 1);
});

test("ringkasan harian tidak dikirim sebelum waktunya", async () => {
  const local = nowInTimezone(new Date());
  const { service, sent } = createService({
    dailySummaryEnabled: true,
    dailySummaryHour: (local.hour + 3) % 24,
    dailySummaryMinute: 0,
    reportGroupId: "120363@g.us",
  });
  service.state = WHATSAPP_STATES.READY;

  await service.sendDailySummaryIfDue();

  assert.equal(sent.length, 0);
});

test("ringkasan harian memakai grup terakhir yang mengirim perintah", async () => {
  const local = nowInTimezone(new Date());
  const { service, sent } = createService({
    dailySummaryEnabled: true,
    dailySummaryHour: local.hour,
    dailySummaryMinute: local.minute,
  });
  service.state = WHATSAPP_STATES.READY;

  await service.handleMessage(createMessage("#complaint AC rusak"));
  sent.length = 0;

  await service.sendDailySummaryIfDue();

  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "120363@g.us");
});
