import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";

import { prepareWhatsAppForward, WhatsAppService, WHATSAPP_STATES } from "../src/whatsapp.js";
import { BOT_CONFIG, nowInTimezone } from "../src/commands.js";
import { checklistDueForms, checklistSlot } from "../shared/checklists.js";
import config from "../src/config.js";

function createStore(settings = {}) {
  const tickets = [];
  const tokenPurchases = [];
  const logs = [];
  let counter = 0;
  return {
    tickets,
    tokenPurchases,
    logs,
    async listTokenRoomNames() {
      return ["Kamar 203", "Lobby", "Étage", "D107"];
    },
    async getSettings() {
      return {
        enabled: true,
        groupOnly: true,
        allowedGroupIds: ["120363@g.us", "group@g.us"],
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
    async findDuplicateTicket({ messageId, chatId, senderId, rawMessage }) {
      return tickets.find((item) => (messageId && item.message_id === messageId) || (
        senderId && item.group_id === chatId && item.source_sender_id === senderId &&
        item.source_message === rawMessage &&
        Date.now() - Date.parse(item.source_recorded_at) >= 0 &&
        Date.now() - Date.parse(item.source_recorded_at) <= 5 * 60 * 1000
      )) || null;
    },
    async createTicket(ticket) {
      const stored = {
        ...ticket,
        progress_updates: Array.isArray(ticket.progress_updates) ? [...ticket.progress_updates] : [],
        photos: Array.isArray(ticket.photos)
          ? [...ticket.photos]
          : (ticket.photo ? [ticket.photo] : []),
        created_record_at: new Date().toISOString(),
      };
      delete stored.photo;
      tickets.push(stored);
      return stored;
    },
    async createTokenPurchase(purchase) {
      const existing = tokenPurchases.find((item) => item.message_id === purchase.message_id);
      if (existing) return { purchase: existing, created: false };
      const stored = { id: `token-${tokenPurchases.length + 1}`, ...purchase };
      tokenPurchases.push(stored);
      return { purchase: stored, created: true };
    },
    async createTicketUpdate(ticketId, input) {
      const ticket = tickets.find((item) => item.ticket_id === ticketId);
      if (!ticket) return null;
      const photos = [...(input.photos || [])];
      ticket.progress_updates.push({
        id: `progress-${ticket.progress_updates.length + 1}`,
        ...input,
        created_record_at: new Date().toISOString(),
        photos,
      });
      ticket.photos.push(...photos);
      ticket.updated_at = input.created_at;
      ticket.updated_by = input.author;
      return ticket;
    },
    async completeTicket(ticketId, input) {
      const ticket = tickets.find((item) => item.ticket_id === ticketId);
      if (!ticket) return null;
      ticket.progress_updates.push({
        id: `completion-${ticket.progress_updates.length + 1}`,
        kind: "completion",
        note: input.note || "Pekerjaan diselesaikan",
        ...input,
      });
      ticket.photos.push(...(input.photos || []));
      ticket.status = "SELESAI";
      ticket.resolution = input.note || ticket.resolution;
      ticket.closed_at = input.created_at;
      ticket.updated_at = input.created_at;
      ticket.updated_by = input.author;
      return ticket;
    },
    async attachPhotoToTicket(ticketId, photo) {
      const ticket = tickets.find((item) => item.ticket_id === ticketId);
      if (!ticket || ticket.photos.length >= BOT_CONFIG.MAX_TICKET_PHOTOS) return null;
      ticket.photos.push(photo);
      return ticket;
    },
    async attachPhotoToTicketUpdate(ticketId, updateId, photo) {
      const ticket = tickets.find((item) => item.ticket_id === ticketId);
      const update = ticket?.progress_updates.find((item) => item.id === updateId);
      if (!ticket || !update || ticket.photos.length >= BOT_CONFIG.MAX_TICKET_PHOTOS) return null;
      update.photos.push(photo);
      ticket.photos.push(photo);
      return ticket;
    },
    async updateTicket(ticketId, patch) {
      const ticket = tickets.find((item) => item.ticket_id === ticketId);
      if (!ticket) return null;
      Object.assign(ticket, patch);
      return ticket;
    },
    async nextTicketId() {
      counter += 1;
      return `tkt122026${counter}`;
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
    type: "chat",
    hasMedia: false,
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

function createService(settings = {}, speakerNotifier) {
  const store = createStore(settings);
  const service = new WhatsAppService({
    store,
    logger: { log() {}, warn() {}, error() {} },
    speakerNotifier,
  });
  const sent = [];
  service.sendMessage = async (chatId, text, options = {}) => {
    sent.push({ chatId, text, options });
    return { ok: true };
  };
  service.sendReaction = async (_chatId, message, reaction) => message.react(reaction);
  return { service, store, sent };
}

function forwardClient() {
  return { pupPage: { async evaluate() {} } };
}

test("pemulihan menunggu antrean lama dan menahan pesan baru hingga selesai", async () => {
  const { service } = createService();
  const processed = [];
  let releaseFirst;
  const firstWait = new Promise((resolve) => { releaseFirst = resolve; });
  service.processMessage = async (item) => {
    processed.push(item.body);
    if (item.body === "first") await firstWait;
  };
  const first = service.handleMessage({ from: "group@g.us", body: "first" });
  const pause = service.pauseForTicketHistory();
  const second = service.handleMessage({ from: "group@g.us", body: "second" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(processed, ["first"]);
  releaseFirst();
  await first;
  await pause;
  assert.deepEqual(processed, ["first"]);
  service.resumeAfterTicketHistory();
  await second;
  assert.deepEqual(processed, ["first", "second"]);
});

test("siklus QR, pemulihan koneksi, dan logout sesi berjalan", async () => {
  const originalSessionDir = config.sessionDir;
  const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "engineering-bot-test-"));
  config.sessionDir = sessionDir;
  const clients = [];

  class FakeClient extends EventEmitter {
    constructor() {
      super();
      this.info = { wid: { user: "628123456789" }, pushname: "Engineering" };
      clients.push(this);
    }

    async initialize() {
      this.emit("qr", "fake-qr");
    }

    async destroy() {
      this.destroyed = true;
    }

    async logout() {
      this.loggedOut = true;
    }
  }

  const service = new WhatsAppService({
    store: createStore(),
    logger: { log() {}, warn() {}, error() {} },
  });
  service.loadWhatsAppModule = async () => ({
    Client: FakeClient,
    LocalAuth: class {},
  });

  let unsubscribe = () => {};
  try {
    const qrReady = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("QR tidak dibuat")), 5000);
      unsubscribe = service.onEvent((event) => {
        if (event.type !== "qr") return;
        clearTimeout(timeout);
        unsubscribe();
        resolve(event.payload.qr);
      });
    });

    await service.start();
    const qr = await qrReady;
    assert.match(qr, /^data:image\/png;base64,/);
    assert.equal(service.status().state, WHATSAPP_STATES.AUTH_REQUIRED);

    clients[0].emit("ready");
    assert.equal(service.status().state, WHATSAPP_STATES.READY);
    assert.equal(service.status().phone, "628123456789");
    assert.equal(service.status().push_name, "Engineering");
    const connectedAt = service.connectedAt;
    clients[0].emit("loading_screen", 50, "late loading event");
    clients[0].emit("authenticated");
    clients[0].emit("qr", "late-qr");
    assert.equal(service.status().state, WHATSAPP_STATES.READY);
    assert.equal(service.connectedAt, connectedAt);
    assert.equal(service.readinessTimer, null);
    assert.equal(service.qrRaw, "");

    clients[0].emit("disconnected", "network");
    assert.equal(service.client, null);
    assert.equal(service.status().state, WHATSAPP_STATES.DISCONNECTED);

    await service.start();
    assert.equal(clients.length, 2);

    const storedSession = path.join(sessionDir, `session-${config.sessionName}`);
    fs.mkdirSync(storedSession, { recursive: true });
    fs.writeFileSync(path.join(storedSession, "auth.data"), "session");
    await service.logout();
    assert.equal(fs.existsSync(storedSession), false);
  } finally {
    unsubscribe();
    await service.stop();
    config.sessionDir = originalSessionDir;
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }
});

test("reset sesi menghapus auth lokal lama lalu memulai pairing baru", async () => {
  const originalSessionDir = config.sessionDir;
  const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "engineering-bot-reset-"));
  config.sessionDir = sessionDir;
  const clients = [];

  class FakeClient extends EventEmitter {
    constructor() {
      super();
      clients.push(this);
    }

    async initialize() {
      if (clients.length === 1) this.emit("authenticated");
      else this.emit("qr", "fresh-qr");
    }

    async destroy() {
      this.destroyed = true;
    }
  }

  const service = new WhatsAppService({
    store: createStore(),
    logger: { log() {}, warn() {}, error() {} },
  });
  service.loadWhatsAppModule = async () => ({
    Client: FakeClient,
    LocalAuth: class {},
  });

  try {
    await service.start();
    assert.equal(service.status().state, WHATSAPP_STATES.AUTHENTICATED);

    const sessionPath = path.join(sessionDir, `session-${config.sessionName}`);
    fs.mkdirSync(sessionPath, { recursive: true });
    const oldAuthFile = path.join(sessionPath, "auth.data");
    fs.writeFileSync(oldAuthFile, "old-session");

    const status = await service.resetSession();

    assert.equal(clients.length, 2);
    assert.equal(clients[0].destroyed, true);
    assert.equal(status.state, WHATSAPP_STATES.AUTH_REQUIRED);
    assert.equal(fs.existsSync(oldAuthFile), false);
  } finally {
    await service.stop();
    config.sessionDir = originalSessionDir;
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }
});

test("koneksi mencoba ulang setelah terputus dan stop membatalkan retry", async () => {
  const originalSessionDir = config.sessionDir;
  const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "engineering-bot-reconnect-"));
  config.sessionDir = sessionDir;
  const clients = [];

  class FakeClient extends EventEmitter {
    constructor() {
      super();
      clients.push(this);
    }

    async initialize() {
      this.emit("ready");
    }

    async sendMessage() {}

    async destroy() {}
  }

  const service = new WhatsAppService({
    store: createStore(),
    logger: { log() {}, warn() {}, error() {} },
    sleep: async () => {},
    reconnectInitialDelayMs: 5,
    reconnectMaxDelayMs: 10,
  });
  service.loadWhatsAppModule = async () => ({
    Client: FakeClient,
    LocalAuth: class {},
  });

  let unsubscribe = () => {};
  try {
    await service.start();
    assert.equal(service.status().state, WHATSAPP_STATES.READY);

    const reconnected = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Retry koneksi tidak terjadi")), 2000);
      unsubscribe = service.onEvent((event) => {
        if (event.type !== "ready" || clients.length !== 2) return;
        clearTimeout(timeout);
        unsubscribe();
        resolve();
      });
    });

    service.sendQueue = new Promise(() => {});
    service.messageQueues.set("120363@g.us", new Promise(() => {}));
    clients[0].emit("disconnected", "network");
    assert.equal(service.messageQueues.size, 0);
    await reconnected;
    assert.equal(clients.length, 2);
    assert.equal(service.status().state, WHATSAPP_STATES.READY);
    await service.sendMessage("120363@g.us", "balasan setelah koneksi pulih");

    clients[1].emit("disconnected", "network");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(service.status().reconnect_pending, true);
    await service.stop();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(clients.length, 2);
    assert.equal(service.status().state, WHATSAPP_STATES.DISCONNECTED);
  } finally {
    unsubscribe();
    await service.stop();
    config.sessionDir = originalSessionDir;
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }
});

test("kegagalan inisialisasi dijadwalkan untuk dicoba ulang", async () => {
  const originalSessionDir = config.sessionDir;
  const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "engineering-bot-start-retry-"));
  config.sessionDir = sessionDir;
  const clients = [];

  class FakeClient extends EventEmitter {
    constructor() {
      super();
      clients.push(this);
    }

    async initialize() {
      if (clients.length === 1) throw new Error("temporary launch failure");
      this.emit("ready");
    }

    async destroy() {}
  }

  const service = new WhatsAppService({
    store: createStore(),
    logger: { log() {}, warn() {}, error() {} },
    reconnectInitialDelayMs: 5,
    reconnectMaxDelayMs: 10,
  });
  service.loadWhatsAppModule = async () => ({
    Client: FakeClient,
    LocalAuth: class {},
  });

  let unsubscribe = () => {};
  try {
    const readyAfterRetry = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Retry inisialisasi tidak terjadi")), 2000);
      unsubscribe = service.onEvent((event) => {
        if (event.type !== "ready") return;
        clearTimeout(timeout);
        unsubscribe();
        resolve();
      });
    });

    const initialStatus = await service.start();
    assert.equal(initialStatus.reconnect_pending, true);
    await readyAfterRetry;
    assert.equal(clients.length, 2);
    assert.equal(service.status().state, WHATSAPP_STATES.READY);
  } finally {
    unsubscribe();
    await service.stop();
    config.sessionDir = originalSessionDir;
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }
});

test("jeda balasan WhatsApp dipilih acak antara 3 dan 10 detik untuk setiap pesan", async () => {
  const delays = [];
  const randomValues = [0, 1, 0.5];
  const service = new WhatsAppService({
    store: createStore(),
    logger: { log() {}, warn() {}, error() {} },
    random: () => randomValues.shift(),
    sleep: async (delay) => delays.push(delay),
  });
  let sentCount = 0;
  service.client = {
    async sendMessage() {
      sentCount += 1;
    },
  };
  service.state = WHATSAPP_STATES.READY;

  await Promise.all([
    service.sendMessage("group@g.us", "pesan 1"),
    service.sendMessage("group@g.us", "pesan 2"),
    service.sendMessage("group@g.us", "pesan 3"),
  ]);

  assert.equal(sentCount, 3);
  assert.deepEqual(delays, [3000, 10000, 6500]);
  assert.ok(delays.every((delay) => delay >= 3000 && delay <= 10000));
});

test("reaksi dan pesan memakai antrean dan jeda yang sama", async () => {
  const events = [];
  const service = new WhatsAppService({
    store: createStore(),
    logger: { warn() {} },
    random: () => 0,
    sleep: async (delay) => events.push(`delay:${delay}`),
  });
  service.state = WHATSAPP_STATES.READY;
  service.client = { async sendMessage() { events.push("message"); } };
  const message = { async react() { events.push("reaction"); } };

  await Promise.all([
    service.sendReaction("group@g.us", message, "✅"),
    service.sendMessage("group@g.us", "balasan"),
    service.sendReaction("group@g.us", message, "✅"),
  ]);
  assert.deepEqual(events, ["delay:3000", "reaction", "delay:3000", "message", "delay:3000", "reaction"]);
});

test("reaksi gagal tidak menghalangi pesan berikutnya dalam antrean", async () => {
  const service = new WhatsAppService({
    store: createStore(),
    logger: { warn() {} },
    sleep: async () => {},
  });
  let sent = 0;
  service.state = WHATSAPP_STATES.READY;
  service.client = { async sendMessage() { sent += 1; } };
  const reaction = service.sendReaction("group@g.us", { async react() { throw new Error("reaksi gagal"); } }, "✅");
  const reply = service.sendMessage("group@g.us", "balasan");
  await assert.rejects(reaction, /reaksi gagal/);
  await reply;
  assert.equal(sent, 1);
});

test("aksi lama dibatalkan bila antrean direset saat menunggu jeda", async () => {
  let release;
  const service = new WhatsAppService({
    store: createStore(),
    logger: { warn() {} },
    sleep: () => new Promise((resolve) => { release = resolve; }),
  });
  let sent = 0;
  service.state = WHATSAPP_STATES.READY;
  service.client = { async sendMessage() { sent += 1; } };
  const pending = service.sendReaction("group@g.us", { async react() { sent += 1; } }, "✅");
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  service.resetSendQueue();
  release();
  await assert.rejects(pending, /Koneksi WhatsApp berubah/);
  assert.equal(sent, 0);
});

test("pesan dari grup yang tidak diizinkan diabaikan dan tidak menjadi grup ringkasan", async () => {
  const { service, store, sent } = createService({ allowedGroupIds: [] });

  await service.handleMessage(createMessage("#ticket AC rusak"));

  assert.equal(store.tickets.length, 0);
  assert.equal(sent.length, 0);
  assert.equal(service.lastKnownGroupId, "");
  assert.equal(service.receivedCount, 0);
});

test("pembelian token dicatat dari beberapa admin di grup yang diizinkan", async () => {
  const { service, store, sent } = createService({ allowedTokenSenderIds: ["628123@c.us", "628456@c.us"] });
  await service.handleMessage(createMessage("#Kamar 203 20k isi token AC"));
  await service.handleMessage(createMessage("#Lobby 1 jt perawatan", {
    author: "628456@c.us",
  }));

  assert.equal(store.tokenPurchases.length, 2);
  assert.equal(store.tokenPurchases[0].room_name, "Kamar 203");
  assert.equal(store.tokenPurchases[0].amount, 20_000);
  assert.equal(store.tokenPurchases[0].group_id, "120363@g.us");
  assert.equal(store.tokenPurchases[1].amount, 1_000_000);
  assert.equal(store.tokenPurchases[1].group_id, "120363@g.us");
  assert.match(sent[0].text, /Rp20\.000/);
  assert.match(sent[1].text, /Rp1\.000\.000/);
});

test("pembelian token ditolak untuk non-admin, chat pribadi, grup lain, dan daftar kosong", async () => {
  const { service, store } = createService({
    groupOnly: false,
    allowedTokenSenderIds: ["628123@c.us"],
  });
  let downloaded = false;
  await service.handleMessage(createMessage("#Kamar 203 20k isi token AC", {
    author: "628999@c.us",
    hasMedia: true,
    async downloadMedia() { downloaded = true; },
  }));
  await service.handleMessage(createMessage("#Kamar 203 20k isi token AC", {
    from: "628123@c.us", author: "", isGroup: false,
  }));
  await service.handleMessage(createMessage("#Kamar 203 20k isi token AC", {
    from: "unapproved@g.us",
  }));
  const empty = createService({ allowedTokenSenderIds: [] });
  await empty.service.handleMessage(createMessage("#Kamar 203 20k isi token AC"));
  await service.handleMessage(createMessage("#ticket AC rusak", { author: "628999@c.us" }));

  assert.equal(store.tokenPurchases.length, 0);
  assert.equal(empty.store.tokenPurchases.length, 0);
  assert.equal(downloaded, false);
  assert.equal(store.tickets.length, 1);
});

test("pengirim LID hanya diizinkan bila dipetakan ke nomor admin oleh WhatsApp", async () => {
  const { service, store } = createService({ allowedTokenSenderIds: ["628123@c.us"] });
  service.client = {
    async getContactLidAndPhone() {
      return [{ lid: "98765@lid", pn: "628123@c.us" }];
    },
  };
  await service.handleMessage(createMessage("#Kamar 203 20k isi token AC", { author: "98765@lid" }));
  await service.handleMessage(createMessage("#Kamar 203 20k isi token AC", { author: "99999@lid" }));
  assert.equal(store.tokenPurchases.length, 1);
  assert.equal(store.tokenPurchases[0].sender_phone, "628123");
});

test("kontak WhatsApp memverifikasi pengirim LID saat pemetaan langsung tidak tersedia", async () => {
  for (const getContactLidAndPhone of [undefined, async () => [], async () => { throw new Error("tidak tersedia"); }]) {
    const { service, store } = createService({
      allowedTokenSenderIds: ["628123@c.us"],
      tokenSourceGroupId: "120363@g.us",
      tokenSaveGroupId: "group@g.us",
    });
    service.client = { getContactLidAndPhone };
    service.queueWhatsAppAction = async (target, action) => action(forwardClient(), target);
    const forwarded = [];
    await service.handleMessage(createMessage("#D107 20k listrik", {
      author: "98765@lid",
      getContact: async () => ({ id: { _serialized: "628123@c.us" }, name: "Admin" }),
      forward: async (target) => forwarded.push(target),
    }));
    assert.deepEqual(forwarded, ["group@g.us"]);
    assert.equal(store.tokenPurchases.length, 1);
    assert.equal(store.tokenPurchases[0].sender_phone, "628123");
  }
});

test("LID tanpa nomor kontak terverifikasi tidak diberi akses meski nama profil cocok", async () => {
  const { service, store } = createService({
    allowedTokenSenderIds: ["628123@c.us"],
    tokenSourceGroupId: "120363@g.us",
    tokenSaveGroupId: "group@g.us",
  });
  service.client = { getContactLidAndPhone: async () => [] };
  let forwarded = 0;
  for (const contact of [
    { id: { _serialized: "98765@lid" }, name: "Admin" },
    { id: { _serialized: "628999@c.us" }, name: "Admin" },
  ]) {
    await service.handleMessage(createMessage("#D107 20k listrik", {
      author: "98765@lid",
      getContact: async () => contact,
      forward: async () => { forwarded += 1; },
    }));
  }
  assert.equal(forwarded, 0);
  assert.equal(store.tokenPurchases.length, 0);
});

test("akses token berdasarkan nomor, bukan nama profil, termasuk nama ruangan non-ASCII", async () => {
  const { service, store, sent } = createService({
    allowedTokenSenderIds: ["628123@c.us"],
    autoReplyEnabled: true,
  });
  let reactions = 0;
  await service.handleMessage(createMessage("#Étage 20k isi token", {
    author: "628999@c.us",
    getContact: async () => ({ name: "Admin Engineers" }),
    react: async () => { reactions += 1; },
  }));
  assert.equal(store.tokenPurchases.length, 0);
  assert.equal(sent.length, 0);
  assert.equal(reactions, 0);
  assert.equal(store.logs.length, 0);

  await service.handleMessage(createMessage("#Étage 20k isi token"));
  assert.equal(store.tokenPurchases.length, 1);
  assert.equal(store.tokenPurchases[0].room_name, "Étage");
});

test("pesan Room Short menyimpan nama lengkap dan menolak nama ambigu", async () => {
  const { service, store, sent } = createService({ allowedTokenSenderIds: ["628123@c.us"] });
  store.listTokenRoomNames = async () => [
    { name: "BG18", room_name: "G218" },
    { name: "G218", room_name: "G218" },
    { name: "sama", room_name: "G218" },
    { name: "SAMA", room_name: "G219" },
  ];
  await service.handleMessage(createMessage("#BG18 50k topup"));
  await service.handleMessage(createMessage("#SAMA 50k topup"));
  assert.equal(store.tokenPurchases.length, 1);
  assert.equal(store.tokenPurchases[0].room_name, "G218");
  assert.ok(sent.some((item) => item.text.includes("beberapa room")));
});

test("foto yang dilampirkan pada perintah token ikut disimpan sebagai bukti", async () => {
  const { service, store, sent } = createService({ allowedTokenSenderIds: ["628123@c.us"] });
  const image = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);
  await service.handleMessage(createMessage("#Kamar 203 20k isi token AC", {
    type: "image",
    hasMedia: true,
    async downloadMedia() {
      return { mimetype: "image/jpeg", data: image.toString("base64") };
    },
  }));

  assert.equal(store.tokenPurchases.length, 1);
  assert.equal(store.tokenPurchases[0].photo.mimeType, "image/jpeg");
  assert.deepEqual(store.tokenPurchases[0].photo.data, image);
  assert.match(sent[0].text, /Bukti foto: tersimpan/);
});

test("meneruskan semua pesan admin dari grup sumber, termasuk format salah dan media", async () => {
  const { service, store } = createService({
    allowedTokenSenderIds: ["628123@c.us"],
    tokenSourceGroupId: "120363@g.us",
    tokenSaveGroupId: "group@g.us",
  });
  const forwarded = [];
  service.queueWhatsAppAction = async (target, action) => action(forwardClient(), target);
  const makeForward = (body, options = {}) => createMessage(body, {
    async forward(target) { forwarded.push({ body, target }); },
    ...options,
  });
  const invalid = makeForward("#bukanroom 20k listrik");
  await service.handleMessage(invalid);
  await service.handleMessage(invalid);
  await service.handleMessage(makeForward("", { hasMedia: true }));
  await service.handleMessage(makeForward("", { type: "location" }));
  await service.handleMessage(makeForward("#D107 20k listrik"));
  await service.handleMessage(makeForward("orang lain", { author: "628999@c.us" }));
  await service.handleMessage(makeForward("#D107 20k listrik", { from: "group@g.us" }));
  assert.equal(forwarded.length, 4);
  assert.ok(forwarded.every((item) => item.target === "group@g.us"));
  assert.equal(store.tokenPurchases.length, 1);
  assert.equal(store.tokenPurchases[0].room_name, "D107");
});

test("memuat modul penerusan WhatsApp hanya jika belum tersedia", async () => {
  for (const alreadyLoaded of [true, false]) {
    let loaded = alreadyLoaded;
    let loads = 0;
    const window = {
      require(name) {
        if (name === "WAWebChatForwardMessage") return loaded ? { forwardMessages() {} } : undefined;
        if (name === "WAWebForwardMessageFlowLoadable") {
          return { async requireBundle() { loads += 1; loaded = true; } };
        }
      },
    };
    const client = {
      pupPage: {
        async evaluate(fn) { return vm.runInNewContext(`(${fn.toString()})()`, { window }); },
      },
    };
    await prepareWhatsAppForward(client);
    assert.equal(loads, alreadyLoaded ? 0 : 1);
  }
});

test("meneruskan pesan setelah modul WhatsApp dimuat dan tetap mencatat token", async () => {
  const { service, store } = createService({
    allowedTokenSenderIds: ["628123@c.us"],
    tokenSourceGroupId: "120363@g.us",
    tokenSaveGroupId: "group@g.us",
  });
  let loaded = false;
  const window = {
    require(name) {
      if (name === "WAWebChatForwardMessage") return loaded ? { forwardMessages() {} } : undefined;
      if (name === "WAWebForwardMessageFlowLoadable") return { async requireBundle() { loaded = true; } };
    },
  };
  const client = {
    pupPage: {
      async evaluate(fn) { return vm.runInNewContext(`(${fn.toString()})()`, { window }); },
    },
  };
  service.queueWhatsAppAction = async (target, action) => action(client, target);
  const forwarded = [];
  await service.handleMessage(createMessage("#D107 20k listrik", {
    async forward(target) {
      assert.equal(loaded, true);
      forwarded.push(target);
    },
  }));
  assert.deepEqual(forwarded, ["group@g.us"]);
  assert.equal(store.tokenPurchases.length, 1);
});

test("penerusan gagal dengan jelas bila modul WhatsApp tidak tersedia dan transaksi tetap dicatat", async () => {
  const { service, store, sent } = createService({
    allowedTokenSenderIds: ["628123@c.us"],
    tokenSourceGroupId: "120363@g.us",
    tokenSaveGroupId: "group@g.us",
  });
  let forwardCount = 0;
  const client = {
    pupPage: {
      async evaluate(fn) {
        return vm.runInNewContext(`(${fn.toString()})()`, { window: { require() {} } });
      },
    },
  };
  await assert.rejects(prepareWhatsAppForward(client), /Modul penerusan WhatsApp tidak tersedia/);
  service.queueWhatsAppAction = async (target, action) => action(client, target);
  await service.handleMessage(createMessage("#D107 20k listrik", {
    async forward() { forwardCount += 1; },
  }));
  assert.equal(forwardCount, 0);
  assert.equal(store.tokenPurchases.length, 1);
  assert.ok(sent.some((item) => item.text.includes("gagal diteruskan")));
});

test("kegagalan meneruskan dan membaca database room dilaporkan", async () => {
  const { service, store, sent } = createService({
    allowedTokenSenderIds: ["628123@c.us"],
    tokenSourceGroupId: "120363@g.us",
    tokenSaveGroupId: "group@g.us",
  });
  service.queueWhatsAppAction = async () => { throw new Error("offline"); };
  store.listTokenRoomNames = async () => { throw new Error("offline"); };
  await service.handleMessage(createMessage("#D107 20k listrik"));
  assert.equal(store.tokenPurchases.length, 0);
  assert.ok(sent.some((item) => item.text.includes("gagal diteruskan")));
  assert.ok(sent.some((item) => item.text.includes("Database room tidak tersedia")));
});

test("pengiriman langsung ke grup yang tidak diizinkan ditolak", async () => {
  const service = new WhatsAppService({
    store: createStore({ allowedGroupIds: ["120363@g.us"] }),
    logger: { log() {}, warn() {}, error() {} },
    sleep: async () => {},
  });
  let sent = 0;
  service.client = { async sendMessage() { sent += 1; } };
  service.state = WHATSAPP_STATES.READY;

  await assert.rejects(
    service.sendMessage("120364@g.us", "pesan manual"),
    /belum diizinkan/,
  );
  assert.equal(sent, 0);
});

test("balasan menunggu koneksi kembali sebelum dikirim", async () => {
  const service = new WhatsAppService({
    store: createStore(),
    logger: { log() {}, warn() {}, error() {} },
    sleep: async () => {},
    sendReadyTimeoutMs: 100,
  });
  let sent = 0;
  service.state = WHATSAPP_STATES.DISCONNECTED;

  const pending = service.sendMessage("group@g.us", "balasan");
  setTimeout(() => {
    service.client = {
      async sendMessage() {
        sent += 1;
      },
    };
    service.state = WHATSAPP_STATES.READY;
  }, 10);

  await pending;

  assert.equal(sent, 1);
});

test("timeout pengiriman melepaskan antrean agar pesan berikutnya tetap terkirim", async () => {
  const service = new WhatsAppService({
    store: createStore(),
    logger: { log() {}, warn() {}, error() {} },
    sleep: async () => {},
    sendTimeoutMs: 10,
  });
  let sendCount = 0;
  service.client = {
    sendMessage() {
      sendCount += 1;
      if (sendCount === 1) return new Promise(() => {});
      return Promise.resolve();
    },
  };
  service.state = WHATSAPP_STATES.READY;

  const firstSend = service.sendMessage("group@g.us", "balasan pertama");
  const secondSend = service.sendMessage("group@g.us", "balasan kedua");

  await assert.rejects(firstSend, /Pengiriman WhatsApp tidak selesai/);
  await secondSend;

  assert.equal(sendCount, 2);
});

test("ticket jadwal berulang tidak digandakan saat eksekusi diulang", async () => {
  const runs = new Map();
  const tickets = [];
  const announcements = [];
  let nextId = 0;
  const store = {
    available: true,
    async listSchedules() {
      return [];
    },
    async ensureScheduleRun(run) {
      if (!runs.has(run.run_key)) runs.set(run.run_key, { ...run, id: run.run_key });
      return runs.get(run.run_key);
    },
    async findTicketByScheduleRunId(runKey) {
      return tickets.find((ticket) => ticket.schedule_run_id === runKey) || null;
    },
    async nextTicketId() {
      nextId += 1;
      return `tkt032026${nextId}`;
    },
    async createTicket(ticket) {
      tickets.push(ticket);
      return ticket;
    },
    async updateScheduleRun(runId, patch) {
      const run = runs.get(runId);
      Object.assign(run, patch);
      return run;
    },
  };
  const service = new WhatsAppService({
    store,
    logger: { log() {}, warn() {}, error() {} },
    speakerNotifier: {
      async announce(ticket) {
        announcements.push(ticket);
        return true;
      },
    },
  });
  const schedule = {
    id: "schedule-1",
    name: "Inspeksi filter",
    description: "Bersihkan filter AC",
    frequency: "MONTHLY",
    group_id: "120363@g.us",
    group_name: "Engineering",
    reminder_minutes: 60,
  };
  const scheduledAt = new Date("2026-03-15T02:00:00.000Z");

  const first = await service.createScheduledTicket(schedule, scheduledAt);
  const retry = await service.createScheduledTicket(schedule, scheduledAt);

  assert.equal(first.ticket_id, retry.ticket_id);
  assert.equal(tickets.length, 1);
  assert.equal(tickets[0].type, "MAINTENANCE");
  assert.equal(tickets[0].status, "BARU");
  assert.equal(announcements.length, 1);
  assert.equal(announcements[0].ticket_id, first.ticket_id);
});

test("pengingat jadwal dikirim sekali saat memasuki jendela satu jam", async () => {
  const runs = new Map();
  const scheduledFor = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const schedule = {
    id: "schedule-reminder",
    name: "Inspeksi filter",
    description: "Bersihkan filter AC",
    frequency: "MONTHLY",
    active: true,
    next_run_at: scheduledFor,
    group_id: "120363@g.us",
    group_name: "Engineering",
    reminder_minutes: 60,
  };
  const store = {
    available: true,
    async getSettings() {
      return { allowedGroupIds: ["120363@g.us"] };
    },
    async listSchedules() {
      return [{ ...schedule }];
    },
    async ensureScheduleRun(run) {
      if (!runs.has(run.run_key)) runs.set(run.run_key, { ...run, id: run.run_key });
      return runs.get(run.run_key);
    },
    async listPendingScheduleReminders() {
      return [...runs.values()].filter((run) => run.reminder_status === "PENDING");
    },
    async updateScheduleRun(runId, patch) {
      const run = runs.get(runId);
      Object.assign(run, patch);
      return run;
    },
  };
  const service = new WhatsAppService({
    store,
    logger: { log() {}, warn() {}, error() {} },
  });
  const sent = [];
  service.state = WHATSAPP_STATES.READY;
  service.sendMessage = async (groupId, text) => sent.push({ groupId, text });

  await service.processSchedules();
  await service.processSchedules();

  assert.equal(sent.length, 1);
  assert.equal(sent[0].groupId, "120363@g.us");
  assert.match(sent[0].text, /Inspeksi filter/);
  assert.equal([...runs.values()][0].reminder_status, "SENT");
  assert.equal([...runs.values()][0].status, "SCHEDULED");
});

function checklistService(settings, filled = new Set()) {
  const saved = { allowedGroupIds: ["120363@g.us", "120364@g.us"], ...settings };
  const store = {
    available: true,
    async getSettings() { return structuredClone(saved); },
    async saveSettings(patch) { Object.assign(saved, structuredClone(patch)); },
    async listChecklistFilled() { return filled; },
  };
  const service = new WhatsAppService({ store, logger: { log() {}, warn() {}, error() {} } });
  service.state = WHATSAPP_STATES.READY;
  return { service, store, saved };
}

test("pengingat checklist hanya dikirim ke grup terpilih yang masih diizinkan", async () => {
  const { service, saved } = checklistService({
    checklistReminderGroupIds: ["120363@g.us", "120364@g.us", "unapproved@g.us", "120363@g.us"],
  });
  const sent = [];
  service.sendMessage = async (group, text) => sent.push({ group, text });
  const now = new Date("2026-12-22T00:01:00Z");
  await service.processChecklistReminders(now);
  await service.processChecklistReminders(now);
  assert.deepEqual(sent.map((item) => item.group), ["120363@g.us", "120364@g.us"]);
  assert.match(sent[0].text, /Checklist Shift Pagi/);
  assert.equal(saved.checklistReminderState.sent.length, 2);

  saved.checklistReminderGroupIds = [];
  await service.processChecklistReminders(new Date("2026-12-22T08:01:00Z"));
  assert.equal(sent.length, 2);
});

test("pengingat checklist mencoba ulang hanya grup yang gagal", async () => {
  const { service } = checklistService({ checklistReminderGroupIds: ["120363@g.us", "120364@g.us"] });
  const attempts = [];
  let fail = true;
  service.sendMessage = async (group) => {
    attempts.push(group);
    if (group === "120363@g.us" && fail) throw new Error("koneksi terputus");
  };
  const now = new Date("2026-12-22T00:01:00Z");
  await assert.rejects(service.processChecklistReminders(now), /koneksi terputus/);
  fail = false;
  await service.processChecklistReminders(now);
  assert.deepEqual(attempts, ["120363@g.us", "120364@g.us", "120363@g.us"]);
});

test("pengingat susulan checklist hanya memuat formulir yang belum diisi", async () => {
  const due = checklistDueForms("2026-12-22", "PAGI");
  const filled = new Set(due.slice(1).map((form) => `${form.id}|${checklistSlot(form, "2026-12-22", "PAGI")}`));
  const { service } = checklistService({ checklistReminderGroupIds: ["120363@g.us"] }, filled);
  const sent = [];
  service.sendMessage = async (_group, text) => sent.push(text);
  const now = new Date("2026-12-22T04:01:00Z");
  await service.processChecklistReminders(now);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /susulan/);
  assert.ok(sent[0].includes(due[0].title));
  assert.ok(!sent[0].includes(due[1].title));
});

test("pengingat lama tidak diduplikasi dan kegagalan menyimpan status menghentikan pengiriman", async () => {
  const { service, store } = checklistService({
    reportGroupId: "120363@g.us",
    checklistReminderState: { date: "2026-12-22", sent: ["2026-12-22:PAGI:first"] },
  });
  const sent = [];
  service.sendMessage = async (group) => sent.push(group);
  const now = new Date("2026-12-22T00:01:00Z");
  await service.processChecklistReminders(now);
  assert.deepEqual(sent, []);
  store.getSettings = async () => ({
    allowedGroupIds: ["120363@g.us"],
    checklistReminderGroupIds: ["120363@g.us"],
  });
  store.saveSettings = async () => { throw new Error("gagal menyimpan status"); };
  await assert.rejects(service.processChecklistReminders(now), /gagal menyimpan status/);
  assert.deepEqual(sent, []);
});

test("pengingat checklist tidak dikirim ketika data checklist tidak tersedia", async () => {
  const { service, store, saved } = checklistService({ checklistReminderGroupIds: ["120363@g.us"] });
  let sent = false;
  service.sendMessage = async () => { sent = true; };
  store.listChecklistFilled = async () => { throw new Error("database tidak tersedia"); };
  await assert.rejects(service.processChecklistReminders(new Date("2026-12-22T00:01:00Z")), /database tidak tersedia/);
  assert.equal(sent, false);
  assert.equal(saved.checklistReminderState, undefined);
});

test("jadwal terlambat diingatkan sekali dan ditandai selesai saat ticket ditutup", async () => {
  const dueAt = new Date(Date.now() - 9 * 60 * 60 * 1000).toISOString();
  const runs = new Map([["r1", {
    id: "r1", schedule_id: "s1", schedule_name: "Cek genset", frequency: "DAILY",
    group_id: "120363@g.us", status: "CREATED", ticket_id: "tkt1", due_at: dueAt,
    scheduled_for: new Date(Date.now() - 20 * 60 * 60 * 1000).toISOString(), completion: "PENDING",
  }]]);
  const ticket = { ticket_id: "tkt1", status: "BARU" };
  const store = {
    available: true,
    async getSettings() { return { allowedGroupIds: ["120363@g.us"] }; },
    async listOpenScheduleRuns() {
      return [...runs.values()].filter((run) => !["DONE", "CANCELLED"].includes(run.completion));
    },
    async findTicket() { return ticket; },
    async updateScheduleRun(id, patch) { return Object.assign(runs.get(id), patch); },
  };
  const service = new WhatsAppService({ store, logger: { log() {}, warn() {}, error() {} } });
  const sent = [];
  service.state = WHATSAPP_STATES.READY;
  service.isAllowedGroup = async () => true;
  service.sendMessage = async (groupId, text) => sent.push({ groupId, text });

  await service.processScheduleCompletions(new Date());
  await service.processScheduleCompletions(new Date());
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /#done tkt1/);
  assert.equal(runs.get("r1").completion, "OVERDUE");

  ticket.status = "SELESAI";
  await service.processScheduleCompletions(new Date());
  assert.equal(runs.get("r1").completion, "DONE");
  assert.equal(sent.length, 1);
});

test("perintah #ticket menyimpan ticket dan membalas pesan pemicu", async () => {
  const { service, store, sent } = createService();
  const message = createMessage("#ticket AC kamar 203 tidak dingin");
  message.id = { _serialized: "incoming-ticket-message" };

  await service.handleMessage(message);

  assert.equal(store.tickets.length, 1);
  assert.equal(store.tickets[0].type, "COMPLAIN");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "120363@g.us");
  assert.equal(sent[0].text, "tkt1220261");
  assert.equal(store.logs.length, 1);
  assert.equal(store.logs[0].command, "#ticket");
  assert.equal(sent[0].options.quotedMessageId, "incoming-ticket-message");
});

test("balasan ticket hanya ID saat reaksi berhasil, termasuk perintah maintenance", async () => {
  const { service, sent } = createService();
  const reactions = [];
  const message = createMessage("#maintenance AC bocor", {
    id: { _serialized: "maintenance-message" },
    async react(reaction) { reactions.push(reaction); },
  });
  await service.handleMessage(message);
  assert.deepEqual(reactions, ["✅"]);
  assert.equal(sent[0].text, "tkt1220261");
  assert.equal(sent[0].options.quotedMessageId, "maintenance-message");
});

test("ticket baru diumumkan sekali dan update berikutnya tidak diumumkan ulang", async () => {
  const announcements = [];
  const { service, store } = createService({}, {
    async announce(ticket) {
      announcements.push(ticket);
      return true;
    },
  });

  await service.handleMessage(createMessage("#ticket AC kamar 203 tidak dingin"));
  await service.handleMessage(createMessage("#update tkt1220261 Filter dibersihkan"));

  assert.equal(store.tickets.length, 1);
  assert.equal(announcements.length, 1);
  assert.equal(announcements[0].ticket_id, "tkt1220261");
  assert.equal(announcements[0].content, "AC kamar 203 tidak dingin");
});

test("kegagalan pengumuman speaker tidak membatalkan ticket atau balasan WhatsApp", async () => {
  const { service, store, sent } = createService({}, {
    async announce() {
      throw new Error("Nest tidak terjangkau");
    },
  });

  await service.handleMessage(createMessage("#ticket Lampu koridor mati"));

  assert.equal(store.tickets.length, 1);
  assert.equal(sent[0].text, "tkt1220261");
});

test("reply ke balasan bot memakai ID ticket untuk #update dan #done", async () => {
  const { service, store, sent } = createService();
  await service.handleMessage(createMessage("#ticket AC kamar 203 bocor"));
  const ticketReply = sent[0].text;

  await service.handleMessage(createMessage("#update Filter dibersihkan", {
    hasQuotedMsg: true,
    async getQuotedMessage() {
      return { fromMe: true, body: ticketReply };
    },
  }));

  assert.equal(store.tickets[0].progress_updates.length, 1);
  assert.equal(store.tickets[0].progress_updates[0].note, "Filter dibersihkan");
  assert.match(sent.at(-1).text, /tkt1220261/);

  const completionPhoto = Buffer.from([0xff, 0xd8, 0xff, 1, 2]);
  await service.handleMessage(createMessage("#done", {
    type: "image",
    hasMedia: true,
    _data: { mimetype: "image/jpeg" },
    async downloadMedia() {
      return { mimetype: "image/jpeg", data: completionPhoto.toString("base64") };
    },
    hasQuotedMsg: true,
    async getQuotedMessage() {
      return { fromMe: true, body: ticketReply };
    },
  }));

  assert.equal(store.tickets[0].status, "SELESAI");
  assert.equal(store.tickets[0].progress_updates[1].note, "");
  assert.deepEqual(store.tickets[0].progress_updates[1].photos[0].data, completionPhoto);
  assert.match(sent.at(-1).text, /tkt1220261/);
  assert.match(sent.at(-1).text, /Dokumentasi penyelesaian: 1 foto/);
});

test("reply ke pesan non-bot atau pesan bot dengan beberapa ID tidak memilih ticket otomatis", async () => {
  const { service, store, sent } = createService();
  await service.handleMessage(createMessage("#ticket AC kamar 203 bocor"));

  await service.handleMessage(createMessage("#done sudah diperbaiki", {
    hasQuotedMsg: true,
    async getQuotedMessage() {
      return { fromMe: false, body: "tkt1220261" };
    },
  }));
  assert.equal(store.tickets[0].status, "BARU");
  assert.match(sent.at(-1).text, /Balas pesan bot/);

  await service.handleMessage(createMessage("#done sudah diperbaiki", {
    hasQuotedMsg: true,
    async getQuotedMessage() {
      return { fromMe: true, body: "tkt1220261 dan tkt1220262" };
    },
  }));
  assert.equal(store.tickets[0].status, "BARU");
  assert.match(sent.at(-1).text, /Balas pesan bot/);
});

test("perintah ticket dengan caption foto menyimpan gambar pada ticket", async () => {
  const { service, store, sent } = createService();
  const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
  const message = createMessage("#ticket AC kamar 203 bocor", {
    type: "image",
    hasMedia: true,
    async downloadMedia() {
      return { mimetype: "image/png", data: image.toString("base64") };
    },
  });

  await service.handleMessage(message);

  assert.equal(store.tickets.length, 1);
  assert.equal(store.tickets[0].content, "AC kamar 203 bocor");
  assert.equal(store.tickets[0].photos[0].mimeType, "image/png");
  assert.deepEqual(store.tickets[0].photos[0].data, image);
  assert.equal(sent[0].text, "tkt1220261");
});

test("perintah #update dengan caption foto menyimpan dokumentasi pada progress ticket", async () => {
  const { service, store, sent } = createService();
  await service.handleMessage(createMessage("#ticket AC kamar 203 bocor"));
  const image = Buffer.from([0xff, 0xd8, 0xff, 1, 2]);
  const message = createMessage("#update tkt1220261 Filter dibersihkan, perlu pemantauan", {
    type: "image",
    hasMedia: true,
    async downloadMedia() {
      return { mimetype: "image/jpeg", data: image.toString("base64") };
    },
  });

  await service.handleMessage(message);

  assert.equal(store.tickets[0].photos.length, 1);
  assert.equal(store.tickets[0].progress_updates.length, 1);
  assert.equal(store.tickets[0].progress_updates[0].note, "Filter dibersihkan, perlu pemantauan");
  assert.deepEqual(store.tickets[0].progress_updates[0].photos[0].data, image);
  assert.match(sent.at(-1).text, /Dokumentasi: 1 foto/);
});

test("perintah #done dengan caption foto menyimpan dokumentasi penyelesaian", async () => {
  const { service, store, sent } = createService();
  await service.handleMessage(createMessage("#ticket AC kamar 203 bocor"));
  const image = Buffer.from([0xff, 0xd8, 0xff, 1, 2]);
  const message = createMessage("#done tkt1220261 Kompresor diganti", {
    type: "image",
    hasMedia: true,
    _data: { mimetype: "image/jpeg" },
    downloadMedia: async () => ({ data: image.toString("base64"), mimetype: "image/jpeg" }),
  });

  await service.handleMessage(message);

  assert.equal(store.tickets[0].status, "SELESAI");
  assert.equal(store.tickets[0].resolution, "Kompresor diganti");
  assert.equal(store.tickets[0].progress_updates.length, 1);
  assert.equal(store.tickets[0].progress_updates[0].kind, "completion");
  assert.deepEqual(store.tickets[0].progress_updates[0].photos[0].data, image);
  assert.match(sent.at(-1).text, /Dokumentasi penyelesaian: 1 foto/);
});

test("foto lanjutan satu album dilampirkan ke update progress terbaru", async () => {
  const { service, store, sent } = createService();
  await service.handleMessage(createMessage("#ticket AC kamar 203 bocor"));
  store.tickets[0].created_record_at = "";
  const firstImage = Buffer.from([0xff, 0xd8, 0xff, 1, 2]);
  const secondImage = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 3]);
  const updateMessage = createMessage("#update tkt1220261 Filter dibersihkan", {
    type: "image",
    hasMedia: true,
    id: { _serialized: "progress-update-with-photo" },
    async downloadMedia() {
      return { mimetype: "image/jpeg", data: firstImage.toString("base64") };
    },
  });
  const albumPhotoMessage = createMessage("", {
    type: "album",
    hasMedia: true,
    id: { _serialized: "progress-update-album-photo" },
    async downloadMedia() {
      return { mimetype: "image/png", data: secondImage.toString("base64") };
    },
  });

  await Promise.all([
    service.handleMessage(updateMessage),
    service.handleMessage(albumPhotoMessage),
  ]);

  assert.equal(store.tickets[0].photos.length, 2);
  assert.equal(store.tickets[0].progress_updates.length, 1);
  assert.deepEqual(
    store.tickets[0].progress_updates[0].photos.map((photo) => photo.data),
    [firstImage, secondImage],
  );
  assert.match(sent.at(-1).text, /laporan progress ticket/);
});

test("foto dalam album yang tiba bersamaan dilampirkan semua ke ticket yang dibuat", async () => {
  const { service, store } = createService();
  const firstImage = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
  const secondImage = Buffer.from([0xff, 0xd8, 0xff, 1, 2]);
  const ticketMessage = createMessage("#ticket AC kamar 203 bocor", {
    type: "image",
    hasMedia: true,
    id: { _serialized: "album-ticket-message" },
    async downloadMedia() {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { mimetype: "image/png", data: firstImage.toString("base64") };
    },
  });
  const albumPhotoMessage = createMessage("", {
    type: "album",
    hasMedia: true,
    id: { _serialized: "album-follow-up-message" },
    async downloadMedia() {
      return { mimetype: "image/jpeg", data: secondImage.toString("base64") };
    },
  });

  await Promise.all([
    service.handleMessage(ticketMessage),
    service.handleMessage(albumPhotoMessage),
  ]);

  assert.equal(store.tickets.length, 1);
  assert.deepEqual(store.tickets[0].photos.map((photo) => photo.mimeType), ["image/png", "image/jpeg"]);
  assert.deepEqual(store.tickets[0].photos.map((photo) => photo.data), [firstImage, secondImage]);
});

test("foto susulan tetap menemukan ticket saat PocketBase tidak mengembalikan created", async () => {
  const { service, store } = createService();
  await service.handleMessage(createMessage("#ticket AC bocor"));
  store.tickets[0].created_record_at = "";

  const image = Buffer.from([0xff, 0xd8, 0xff, 1, 2]);
  await service.handleMessage(createMessage("", {
    type: "image",
    hasMedia: true,
    id: { _serialized: "follow-up-without-system-created" },
    async downloadMedia() {
      return { mimetype: "image/jpeg", data: image.toString("base64") };
    },
  }));

  assert.equal(store.tickets[0].photos.length, 1);
  assert.deepEqual(store.tickets[0].photos[0].data, image);
});

test("foto susulan di chat pribadi bisa dilampirkan walau groupOnly aktif", async () => {
  const { service, store } = createService();
  const privateChatId = "628123@c.us";
  await service.handleMessage(createMessage("#ticket AC bocor", {
    from: privateChatId,
    isGroup: false,
  }));

  const image = Buffer.from([0xff, 0xd8, 0xff, 1, 2]);
  await service.handleMessage(createMessage("", {
    from: privateChatId,
    isGroup: false,
    author: undefined,
    type: "image",
    hasMedia: true,
    id: { _serialized: "private-follow-up-photo" },
    async downloadMedia() {
      return { mimetype: "image/jpeg", data: image.toString("base64") };
    },
  }));

  assert.equal(store.tickets.length, 1);
  assert.equal(store.tickets[0].photos.length, 1);
  assert.deepEqual(store.tickets[0].photos[0].data, image);
});

test("perintah ticket menolak lampiran non-foto/video tanpa membuat ticket", async () => {
  const { service, store, sent } = createService();
  const message = createMessage("#ticket AC kamar 203 bocor", {
    type: "audio",
    hasMedia: true,
    async downloadMedia() {
      assert.fail("media non-foto seharusnya tidak diunduh");
    },
  });

  await service.handleMessage(message);

  assert.equal(store.tickets.length, 0);
  assert.match(sent[0].text, /harus berupa foto/);
});

test("perintah ticket mengunduh foto yang dikirim sebagai dokumen gambar", async () => {
  const { service, store } = createService();
  const image = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);
  const message = createMessage("#ticket AC bocor", {
    type: "document",
    hasMedia: true,
    _data: { mimetype: "image/jpeg" },
    async downloadMedia() {
      return { mimetype: "image/jpeg; charset=binary", data: image.toString("base64") };
    },
  });

  await service.handleMessage(message);

  assert.equal(store.tickets.length, 1);
  assert.equal(store.tickets[0].photos[0].mimeType, "image/jpeg");
  assert.deepEqual(store.tickets[0].photos[0].data, image);
});

test("beberapa foto tanpa caption dilampirkan ke ticket terbaru milik pengirim yang sama", async () => {
  const { service, store, sent } = createService();
  await service.handleMessage(createMessage("#ticket Kran kamar bocor"));
  const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
  const firstPhotoMessage = createMessage("", {
    type: "image",
    hasMedia: true,
    id: { _serialized: "follow-up-photo-message-1" },
    async downloadMedia() {
      return { mimetype: "image/png", data: image.toString("base64") };
    },
  });
  const secondImage = Buffer.from([0xff, 0xd8, 0xff, 1, 2]);
  const secondPhotoMessage = createMessage("", {
    type: "image",
    hasMedia: true,
    id: { _serialized: "follow-up-photo-message-2" },
    async downloadMedia() {
      return { mimetype: "image/jpeg", data: secondImage.toString("base64") };
    },
  });

  await service.handleMessage(firstPhotoMessage);
  await service.handleMessage(secondPhotoMessage);

  assert.equal(store.tickets.length, 1);
  assert.equal(store.tickets[0].photos.length, 2);
  assert.equal(store.tickets[0].photos[0].mimeType, "image/png");
  assert.deepEqual(store.tickets[0].photos[0].data, image);
  assert.equal(store.tickets[0].photos[1].mimeType, "image/jpeg");
  assert.deepEqual(store.tickets[0].photos[1].data, secondImage);
  assert.match(sent[1].text, /Foto berhasil disimpan ke ticket \*tkt1220261\*/);
  assert.equal(store.logs[1].command, "#foto");
  assert.match(sent[2].text, /Foto berhasil disimpan ke ticket \*tkt1220261\*/);
  assert.equal(store.logs[2].command, "#foto");
});

test("foto berikutnya ditolak dengan batas dokumentasi yang jelas", async () => {
  const { service, store, sent } = createService();
  await service.handleMessage(createMessage("#ticket Kran kamar bocor"));
  store.tickets[0].photos = Array.from({ length: BOT_CONFIG.MAX_TICKET_PHOTOS }, () => ({
    mimeType: "image/png",
    data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  }));
  const photoMessage = createMessage("", {
    type: "image",
    hasMedia: true,
    id: { _serialized: "ticket-photo-limit" },
    async downloadMedia() {
      assert.fail("foto tidak perlu diunduh setelah batas tercapai");
    },
  });

  await service.handleMessage(photoMessage);

  assert.match(sent[1].text, /batas 20 foto dokumentasi/);
});

test("perintah ticket menolak file yang bukan gambar valid dan foto di atas 8 MB", async (t) => {
  await t.test("signature gambar tidak valid", async () => {
    const { service, store, sent } = createService();
    const message = createMessage("#ticket AC bocor", {
      type: "image",
      hasMedia: true,
      async downloadMedia() {
        return { mimetype: "image/jpeg", data: Buffer.from("bukan gambar").toString("base64") };
      },
    });

    await service.handleMessage(message);

    assert.equal(store.tickets.length, 0);
    assert.match(sent[0].text, /tidak terbaca sebagai foto yang valid/);
  });

  await t.test("melewati batas ukuran", async () => {
    const { service, store, sent } = createService();
    const message = createMessage("#ticket AC bocor", {
      type: "image",
      hasMedia: true,
      async downloadMedia() {
        return {
          mimetype: "image/jpeg",
          data: "A".repeat(Math.ceil((8 * 1024 * 1024 + 1) * 4 / 3)),
        };
      },
    });

    await service.handleMessage(message);

    assert.equal(store.tickets.length, 0);
    assert.match(sent[0].text, /maksimal 8 MB/);
  });
});

test("ticket menyimpan nama WhatsApp dan nama grup, bukan JID sebagai nama", async () => {
  const { service, store } = createService();
  const message = createMessage("#ticket AC kamar 203 tidak dingin");
  message.getChat = async () => ({
    name: "WRART Guest Services",
    participants: [{
      id: { _serialized: "628123@c.us" },
      contact: { pushname: "Dewi Putri", name: "628123" },
    }],
  });
  message.getContact = async () => ({ pushname: "628123", name: "628123" });

  await service.handleMessage(message);

  assert.equal(store.tickets[0].reporter, "Dewi Putri");
  assert.equal(store.tickets[0].reporter_phone, "628123");
  assert.equal(store.tickets[0].group_name, "WRART Guest Services");
  assert.equal(store.tickets[0].group_id, "120363@g.us");
});

test("nama ticket lama diperbarui dari profil kontak dan metadata grup", async () => {
  const store = createStore();
  store.tickets.push({
    ticket_id: "tkt1220261",
    reporter: "628123",
    reporter_phone: "628123",
    group_id: "120363@g.us",
    group_name: "",
  });
  const service = new WhatsAppService({
    store,
    logger: { log() {}, warn() {}, error() {} },
  });
  service.state = WHATSAPP_STATES.READY;
  service.client = {
    async getChatById() {
      return { name: "WRART Guest Services" };
    },
    async getContactById() {
      return { pushname: "Dewi Putri" };
    },
  };

  await service.enrichTicketNames();

  assert.equal(store.tickets[0].reporter, "Dewi Putri");
  assert.equal(store.tickets[0].group_name, "WRART Guest Services");
});

test("pesan selain ticket di luar grup diabaikan saat groupOnly aktif", async () => {
  const { service, store, sent } = createService();

  await service.handleMessage(createMessage("/list", { from: "628123@c.us", isGroup: false }));

  assert.equal(store.tickets.length, 0);
  assert.equal(sent.length, 0);
});

test("tamu dapat membuat ticket lewat chat pribadi dengan prefix slash", async () => {
  const { service, store, sent } = createService();

  await service.handleMessage(
    createMessage("/tiket AC kamar 203 tidak dingin", {
      from: "628123456789@c.us",
      isGroup: false,
    }),
  );

  assert.equal(store.tickets.length, 1);
  assert.equal(store.tickets[0].reporter_phone, "628123456789");
  assert.equal(store.tickets[0].group_id, "628123456789@c.us");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "628123456789@c.us");
  assert.doesNotMatch(sent[0].text, /^@/);
  assert.equal(store.logs[0].command, "/ticket");
  assert.ok(sent[0].options.quotedMessageId);
});

test("pesan di luar grup diproses saat groupOnly nonaktif", async () => {
  const { service, store } = createService({ groupOnly: false });

  await service.handleMessage(createMessage("#ticket AC rusak", { from: "628123@c.us", isGroup: false }));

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
  const message = createMessage("#ticket Lampu mati");
  message.id = { _serialized: "id-tetap" };

  await service.handleMessage(message);
  await service.handleMessage(message);

  assert.equal(store.tickets.length, 1);
});

test("pesan identik dari pengirim dan grup yang sama memakai ticket sebelumnya", async () => {
  const { service, store, sent } = createService();
  await service.handleMessage(createMessage("#ticket Lampu mati"));
  await service.handleMessage(createMessage("#ticket Lampu mati"));

  assert.equal(store.tickets.length, 1);
  assert.match(sent[1].text, /sudah tercatat.*tkt1220261/);
  assert.equal(store.logs[1].status, "DUPLIKAT");
});

test("perbedaan spasi pada teks asli tetap membuat ticket baru", async () => {
  const { service, store } = createService();
  await service.handleMessage(createMessage("#ticket Lampu mati"));
  await service.handleMessage(createMessage("#ticket Lampu mati "));
  assert.equal(store.tickets.length, 2);
});

test("pengirim LID yang dipetakan dikenali sebagai pengirim ticket yang sama", async () => {
  const { service, store } = createService();
  service.client = {
    async getContactLidAndPhone() {
      return [{ lid: "98765@lid", pn: "628123@c.us" }];
    },
  };
  await service.handleMessage(createMessage("#report Lampu mati", { author: "98765@lid" }));
  await service.handleMessage(createMessage("#report Lampu mati", { author: "628123@c.us" }));
  assert.equal(store.tickets.length, 1);
});

test("foto pada pesan duplikat tidak ditambahkan ke ticket sebelumnya", async () => {
  const { service, store, sent } = createService();
  await service.handleMessage(createMessage("#maintenance AC bocor"));
  const image = Buffer.from([0xff, 0xd8, 0xff, 1, 2]);
  await service.handleMessage(createMessage("#maintenance AC bocor", {
    type: "image",
    hasMedia: true,
    _data: { mimetype: "image/jpeg" },
    downloadMedia: async () => ({ data: image.toString("base64"), mimetype: "image/jpeg" }),
  }));
  assert.equal(store.tickets.length, 1);
  assert.equal(store.tickets[0].photos.length, 0);
  assert.match(sent.at(-1).text, /Lampiran tidak ditambahkan.*#update/);
});

test("ticket grup tanpa identitas pengirim ditolak agar duplikasi tidak terlewat", async () => {
  const { service, store, sent } = createService();
  await service.handleMessage(createMessage("#ticket AC bocor", { author: "" }));
  assert.equal(store.tickets.length, 0);
  assert.match(sent.at(-1).text, /Identitas pengirim tidak tersedia/);
});

test("isi yang berbeda, pengirim lain, grup lain, atau lewat lima menit membuat ticket baru", async () => {
  const { service, store } = createService();
  await service.handleMessage(createMessage("#ticket Lampu mati"));
  await service.handleMessage(createMessage("#ticket lampu mati"));
  await service.handleMessage(createMessage("#ticket Lampu mati", { author: "628999@c.us" }));
  await service.handleMessage(createMessage("#ticket Lampu mati", { from: "group@g.us" }));
  store.tickets[0].source_recorded_at = new Date(Date.now() - 300_001).toISOString();
  await service.handleMessage(createMessage("#ticket Lampu mati"));
  assert.equal(store.tickets.length, 5);
});

test("pemeriksaan tetap berlaku saat bot diinisialisasi ulang", async () => {
  const { service, store } = createService();
  await service.handleMessage(createMessage("#ticket Pintu rusak"));
  const restarted = new WhatsAppService({ store, logger: { log() {}, warn() {}, error() {} } });
  restarted.sendMessage = async () => ({ ok: true });
  restarted.sendReaction = async () => {};
  await restarted.handleMessage(createMessage("#ticket Pintu rusak"));
  assert.equal(store.tickets.length, 1);
});

test("pembuatan ticket tetap berurutan jika antrean pesan direset saat proses berlangsung", async () => {
  const { service, store } = createService();
  const originalCreate = store.createTicket.bind(store);
  let release;
  let started;
  const waitForCreate = new Promise((resolve) => { started = resolve; });
  const waitForRelease = new Promise((resolve) => { release = resolve; });
  store.createTicket = async (ticket) => {
    started();
    await waitForRelease;
    return originalCreate(ticket);
  };
  const first = service.handleMessage(createMessage("#ticket AC bocor"));
  await waitForCreate;
  service.resetMessageQueues();
  const second = service.handleMessage(createMessage("#ticket AC bocor"));
  release();
  await Promise.all([first, second]);
  assert.equal(store.tickets.length, 1);
});

test("pemeriksaan duplikasi yang gagal tidak membuat ticket dan pesan yang sama bisa dicoba lagi", async () => {
  const { service, store, sent } = createService();
  const originalFind = store.findDuplicateTicket;
  store.findDuplicateTicket = async () => { throw new Error("database gagal"); };
  const message = createMessage("#ticket AC bocor");
  await service.handleMessage(message);
  assert.equal(store.tickets.length, 0);
  assert.match(sent[0].text, /database gagal/);
  store.findDuplicateTicket = originalFind;
  await service.handleMessage(message);
  assert.equal(store.tickets.length, 1);
});

test("prefix kustom dipakai saat parsing perintah", async () => {
  const { service, store } = createService({ prefix: "/ticket" });

  await service.handleMessage(createMessage("/ticket ticket Pintu rusak"));
  await service.handleMessage(createMessage("/tiket Jendela macet"));

  assert.equal(store.tickets.length, 2);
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

  await service.handleMessage(createMessage("#ticket AC rusak"));
  sent.length = 0;

  await service.sendDailySummaryIfDue();

  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "120363@g.us");
});
