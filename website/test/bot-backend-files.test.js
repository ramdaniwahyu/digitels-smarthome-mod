import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";

import { BotBackend, computeBotStats, normalizeTokenAlertConfig } from "../backend/features/bot.js";

test("ticket API returns same-origin URLs for legacy PocketBase photo fields", () => {
  const backend = new BotBackend({});

  const ticket = backend.ticketWithPhotoUrl({
    id: "record-id",
    ticket_id: "tkt1220261",
    photo: "photo name.jpg",
  });

  assert.equal(ticket.photo_url, "/pb/api/files/bot_tickets/record-id/photo%20name.jpg");
  assert.deepEqual(ticket.photo_urls, [ticket.photo_url]);
});

test("ticket API returns same-origin URLs for multiple and legacy images", () => {
  const backend = new BotBackend({});

  const ticket = backend.ticketWithPhotoUrl({
    id: "record-id",
    ticket_id: "tkt1220262",
    photo: "legacy photo.jpg",
    photos: ["first photo.jpg", "second.png"],
  });

  assert.deepEqual(ticket.photo_urls, [
    "/pb/api/files/bot_tickets/record-id/first%20photo.jpg",
    "/pb/api/files/bot_tickets/record-id/second.png",
    "/pb/api/files/bot_tickets/record-id/legacy%20photo.jpg",
  ]);
  assert.equal(ticket.photo_url, ticket.photo_urls[0]);
});

test("ticket API normalizes the legacy misspelling for statuses and statistics", () => {
  const backend = new BotBackend({});
  const ticket = backend.ticketWithPhotoUrl({
    id: "record-id",
    ticket_id: "tkt1220263",
    status: "DIBERJAKAN",
  });

  assert.equal(ticket.status, "DIKERJAKAN");
  assert.equal(computeBotStats([ticket]).byStatus.DIKERJAKAN, 1);
});

test("ticket API keeps progress photos attached to their own update", () => {
  const backend = new BotBackend({});
  const ticket = backend.ticketWithPhotoUrl({
    id: "record-id",
    ticket_id: "tkt1220264",
    photos: ["initial.jpg", "progress-1.jpg", "progress-2.png"],
    progress_updates: JSON.stringify([{
      id: "update-id",
      note: "Filter dibersihkan",
      author: "Budi",
      created_at: "2026-12-11 20:00:00",
      photos: ["progress-1.jpg", "progress-2.png"],
    }]),
  });

  assert.deepEqual(ticket.photo_urls, [
    "/pb/api/files/bot_tickets/record-id/initial.jpg",
  ]);
  assert.deepEqual(ticket.progress_updates[0].photo_urls, [
    "/pb/api/files/bot_tickets/record-id/progress-1.jpg",
    "/pb/api/files/bot_tickets/record-id/progress-2.png",
  ]);
  assert.equal("author_phone" in ticket.progress_updates[0], false);
});

test("ticket API resolves PocketBase-generated filenames for older progress photos", () => {
  const backend = new BotBackend({});
  const ticket = backend.ticketWithPhotoUrl({
    id: "record-id",
    ticket_id: "tkt1220267",
    photos: ["update-upload-name_7af3c2.jpg"],
    progress_updates: JSON.stringify([{
      id: "update-id",
      photos: ["update-upload-name.jpg"],
    }]),
  });

  assert.deepEqual(ticket.progress_updates[0].photo_urls, [
    "/pb/api/files/bot_tickets/record-id/update-upload-name_7af3c2.jpg",
  ]);
  assert.deepEqual(ticket.photo_urls, []);
});

test("ticket API uses the configured public PocketBase URL for progress photos", () => {
  const backend = new BotBackend({
    pocketBaseFileUrl(collection, record, fileName) {
      return `https://pb.example.test/pb/api/files/${collection}/${record.id}/${encodeURIComponent(fileName)}`;
    },
  });

  const ticket = backend.ticketWithPhotoUrl({
    id: "record-id",
    ticket_id: "tkt1220265",
    photos: ["done image.jpg"],
    progress_updates: JSON.stringify([{
      id: "completion-id",
      kind: "completion",
      note: "AC sudah normal",
      photos: ["done image.jpg"],
    }]),
  });

  assert.equal(
    ticket.progress_updates[0].photo_urls[0],
    "https://pb.example.test/pb/api/files/bot_tickets/record-id/done%20image.jpg",
  );
  assert.equal(ticket.progress_updates[0].kind, "completion");
  assert.deepEqual(ticket.photo_urls, []);
});

test("public incoming tickets include completion photos without exposing progress metadata", () => {
  const backend = new BotBackend({});
  const incoming = backend.ticketForIncoming({
    ticket_id: "tkt1220266",
    photo_urls: ["/pb/api/files/bot_tickets/record-id/initial.jpg"],
    photo_url: "/pb/api/files/bot_tickets/record-id/initial.jpg",
    progress_updates: [
      {
        kind: "progress",
        photo_urls: ["/pb/api/files/bot_tickets/record-id/progress.jpg"],
      },
      {
        kind: "completion",
        photo_urls: ["/pb/api/files/bot_tickets/record-id/completion.jpg"],
      },
    ],
  });

  assert.deepEqual(incoming.photo_urls, [
    "/pb/api/files/bot_tickets/record-id/initial.jpg",
    "/pb/api/files/bot_tickets/record-id/completion.jpg",
  ]);
  assert.equal(incoming.photo_url, incoming.photo_urls[0]);
  assert.equal("progress_updates" in incoming, false);
});

test("ticket list query fetches only ten records and applies server-side search filters", async () => {
  const backend = new BotBackend({
    pb: {
      collection(name) {
        assert.equal(name, "bot_tickets");
        return {
          async getList(...args) {
            listArgs = args;
            return {
              page: 2,
              perPage: 10,
              totalPages: 4,
              totalItems: 31,
              items: [{ id: "record-id", ticket_id: "tkt1220261", content: "AC bocor" }],
            };
          },
        };
      },
    },
    async ensurePocketBaseAuth() {},
  });
  let listArgs;

  const result = await backend.listTicketPage({
    page: 2,
    query: "AC bocor",
    status: "DIKERJAKAN",
    type: "COMPLAIN",
  });

  assert.equal(listArgs[0], 2);
  assert.equal(listArgs[1], 10);
  assert.equal(listArgs[2].sort, "-created_at");
  assert.match(listArgs[2].filter, /status = "DIKERJAKAN"/);
  assert.match(listArgs[2].filter, /type = "COMPLAIN"/);
  assert.match(listArgs[2].filter, /content ~ "AC"/);
  assert.match(listArgs[2].filter, /content ~ "bocor"/);
  assert.equal(result.tickets.length, 1);
  assert.deepEqual(result.pagination, {
    page: 2,
    perPage: 10,
    totalPages: 4,
    totalItems: 31,
  });
});

test("public inbox fetches 50 filtered records and count-only summaries, then clamps the last page", async () => {
  const calls = [];
  const backend = new BotBackend({
    pb: { collection() { return {
      async getList(page, perPage, options) {
        calls.push({ page, perPage, options });
        if (perPage === 1) return { totalItems: options.filter ? 7 : 101 };
        return { totalPages: 3, totalItems: 101, items: page === 3 ? [{
          id: "last-record", ticket_id: "last", photos: ["finished.jpg"],
          progress_updates: JSON.stringify([{ kind: "completion", photos: ["finished.jpg"] }]),
        }] : [] };
      },
    }; } },
    async ensurePocketBaseAuth() {},
  });
  const result = await backend.listIncomingTickets({ page: 9, query: "AC bocor", status: "DIKERJAKAN", type: "COMPLAIN" });
  const pageCalls = calls.filter((call) => call.perPage === 50);
  assert.deepEqual(pageCalls.map((call) => call.page), [9, 3]);
  assert.match(pageCalls[0].options.filter, /content ~ "AC"/);
  assert.match(pageCalls[0].options.filter, /content ~ "bocor"/);
  assert.match(pageCalls[0].options.filter, /status = "DIBERJAKAN"/);
  assert.deepEqual(result.pagination, { page: 3, perPage: 50, totalPages: 3, totalItems: 101 });
  assert.deepEqual(result.tickets[0].photo_urls, ["/pb/api/files/bot_tickets/last-record/finished.jpg"]);
  assert.equal("progress_updates" in result.tickets[0], false);
  assert.equal(result.stats.total, 101);
  assert.equal(calls.filter((call) => call.perPage === 1).length, 9);
  assert.ok(calls.filter((call) => call.perPage === 1).every((call) => call.options.fields === "id"));
  await backend.listIncomingTickets({ page: 1 });
  assert.equal(calls.filter((call) => call.perPage === 1).length, 9);
});

test("token purchase list is paginated and summary totals include current month spend", async () => {
  const requests = [];
  const currentPurchase = {
    id: "purchase-1",
    room_name: "Kamar 203",
    amount: 20_000,
    purpose: "Isi token AC",
    photo: "receipt proof.jpg",
    created_at: new Date().toISOString(),
  };
  const oldPurchase = {
    room_name: "Lobby",
    amount: 5_000,
    purpose: "Lampu",
    created_at: "2020-01-15T00:00:00.000Z",
  };
  const backend = new BotBackend({
    pb: {
      collection(name) {
        assert.equal(name, "bot_token_purchases");
        return {
          async getList(...args) {
            requests.push(args);
            return {
              totalPages: 2,
              totalItems: 11,
              items: [currentPurchase],
            };
          },
          async getFullList(options) {
            assert.equal(options.fields, "amount,created_at");
            return [currentPurchase, oldPurchase];
          },
        };
      },
    },
    async ensurePocketBaseAuth() {},
  });

  const page = await backend.listTokenPurchasePage({ page: 2, query: "Kamar 203" });
  const summary = await backend.getTokenPurchaseSummary();

  assert.equal(requests[0][0], 2);
  assert.equal(requests[0][1], 10);
  assert.equal(requests[0][2].sort, "-created_at");
  assert.match(requests[0][2].filter, /room_name ~ "Kamar"/);
  assert.match(requests[0][2].filter, /room_name ~ "203"/);
  assert.deepEqual(page.pagination, { page: 2, perPage: 10, totalPages: 2, totalItems: 11 });
  assert.equal(page.purchases[0].photo_url, "/pb/api/files/bot_token_purchases/purchase-1/receipt%20proof.jpg");
  const currentMonth = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    timeZone: "Asia/Makassar",
  }).format(new Date());
  assert.deepEqual(summary, {
    count: 2,
    totalAmount: 25_000,
    monthCount: 1,
    monthAmount: 20_000,
    byMonth: {
      [currentMonth]: { count: 1, amount: 20_000 },
      "2020-01": { count: 1, amount: 5_000 },
    },
  });
});

test("token report embeds stored receipt photos and fails explicitly when they cannot be fetched", async (t) => {
  const png = await sharp({ create: { width: 10, height: 5, channels: 3, background: "#ff0000" } }).png().toBuffer();
  const originalFetch = globalThis.fetch;
  let fail = false;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return fail
      ? new Response("", { status: 404 })
      : new Response(png, { headers: { "content-type": "image/png" } });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const purchase = { id: "abc123", photo: "receipt.png", room_name: "Kamar 203", amount: 20000 };
  const backend = new BotBackend({
    pb: {
      authStore: { token: "admin-token" },
      files: { getURL: (record, name) => `http://pocketbase/api/files/bot_token_purchases/${record.id}/${name}` },
      collection: () => ({
        getOne: async (id) => id === purchase.id ? purchase : { id, photo: "" },
        getList: async () => ({ items: [purchase], totalPages: 1 }),
      }),
    },
    async ensurePocketBaseAuth() {},
  });
  const photo = await backend.getTokenPurchasePhoto("abc123");
  assert.equal(photo.contentType, "image/png");
  assert.deepEqual(photo.bytes, png);
  assert.equal(await backend.getTokenPurchasePhoto("empty"), null);
  assert.equal(request.options.headers.Authorization, "admin-token");

  const report = await backend.buildTokenReportXlsx(100000);
  const workbook = report.toString("latin1");
  assert.match(workbook, /Foto bukti/);
  assert.match(workbook, /xl\/media\/image1\.jpg/);
  assert.match(workbook, /<xdr:col>6<\/xdr:col>/);
  assert.ok(report.includes(Buffer.from([0xff, 0xd8, 0xff])));

  fail = true;
  await assert.rejects(backend.buildTokenReportXlsx(100000), /HTTP 404/);
});

test("token balance subtracts purchases and accepts top ups at any balance", async () => {
  let record = null;
  let feeRecord = null;
  const purchases = [];
  const backend = new BotBackend({
    pb: {
      collection(name) {
        if (name === "bot_token_purchases") {
          return {
            async getFullList(options) {
              assert.equal(options.fields, "amount,admin_fee");
              return purchases;
            },
          };
        }
        assert.equal(name, "bot_token_balance");
        return {
          async getFirstListItem(filter) {
            const current = filter === 'key="admin_fee"' ? feeRecord : record;
            assert.ok(filter === 'key="current"' || filter === 'key="admin_fee"');
            if (current) return current;
            const error = new Error("not found");
            error.status = 404;
            throw error;
          },
          async create(data) {
            if (data.key === "admin_fee") return (feeRecord = { id: "fee-record", ...data });
            record = { id: "balance-record", ...data };
            return record;
          },
          async update(id, data) {
            if (id === "fee-record") return (feeRecord = { ...feeRecord, ...data });
            assert.equal(id, "balance-record");
            record = { ...record, ...data };
            return record;
          },
        };
      },
    },
    async ensurePocketBaseAuth() {},
  });

  assert.deepEqual(await backend.getTokenBalance(), {
    balance: null,
    updated_at: "",
    admin_fee: 0,
    low_balance_threshold: 2_000_000,
  });
  await assert.rejects(backend.saveTokenBalance(-1), (error) => error.statusCode === 400);
  const saved = await backend.saveTokenBalance(10_000_000);
  assert.equal(saved.balance, 10_000_000);
  assert.ok(saved.updated_at);
  assert.deepEqual(await backend.getTokenBalance(), saved);

  purchases.push({ amount: 8_500_000 });
  assert.equal((await backend.getTokenBalance()).balance, 1_500_000);
  const toppedUp = await backend.topUpTokenBalance(1_000_000);
  assert.equal(toppedUp.balance, 2_500_000);
  assert.equal((await backend.topUpTokenBalance(1_000_000)).balance, 3_500_000);

  purchases.push({ amount: 600_000 });
  assert.equal((await backend.getTokenBalance()).balance, 2_900_000);
  assert.equal((await backend.topUpTokenBalance(2_000_000)).balance, 4_900_000);
  await assert.rejects(backend.topUpTokenBalance(0), (error) => error.statusCode === 400);

  await assert.rejects(backend.saveTokenAdminFee(-5), (error) => error.statusCode === 400);
  assert.equal((await backend.saveTokenAdminFee(1_500)).admin_fee, 1_500);
  purchases.push({ amount: 100_000, admin_fee: 1_500 });
  assert.equal((await backend.getTokenBalance()).balance, 4_798_500);
});

test("manual token purchases preserve WhatsApp metadata and adjust balance across top ups", async () => {
  const purchases = [{
    id: "original", room_name: "Lobi", purpose: "Lampu", amount: 20_000, admin_fee: 1_000,
    amount_raw: "20rb", photo: "old.jpg", message_id: "wa-message", sender: "Teknisi",
    group_id: "group", created_at: "2026-01-01T00:00:30.000Z",
  }];
  let balanceRecord = null;
  const backend = new BotBackend({
    pb: {
      collection(name) {
        if (name === "bot_token_purchases") return {
          async getFullList() { return purchases; },
          async getOne(id) { return purchases.find((p) => p.id === id); },
          async create(payload) {
            const data = Object.fromEntries(payload);
            assert.equal(data.photo.type, "image/png");
            const record = { ...data, id: "manual", amount: Number(data.amount), admin_fee: Number(data.admin_fee), photo: "new.png" };
            purchases.push(record);
            return record;
          },
          async update(id, data) {
            const index = purchases.findIndex((p) => p.id === id);
            const fields = data instanceof FormData ? Object.fromEntries(data) : data;
            if (data instanceof FormData) {
              assert.equal(fields.photo.type, "image/png");
              fields.photo = "replacement.png";
              fields.amount = Number(fields.amount);
              fields.admin_fee = Number(fields.admin_fee);
            }
            purchases[index] = { ...purchases[index], ...fields };
            return purchases[index];
          },
        };
        assert.equal(name, "bot_token_balance");
        return {
          async getFirstListItem(filter) {
            if (filter === 'key="current"' && balanceRecord) return balanceRecord;
            const error = new Error("not found");
            error.status = 404;
            throw error;
          },
          async create(data) { return (balanceRecord = { id: "balance", ...data }); },
          async update(id, data) { return (balanceRecord = { ...balanceRecord, ...data }); },
        };
      },
    },
    async ensurePocketBaseAuth() {},
  });
  await backend.saveTokenBalance(100_000);
  await backend.topUpTokenBalance(50_000);
  balanceRecord.adjustment_mode = false;
  balanceRecord.spent_at_credit = 1_000_000;
  assert.equal((await backend.getTokenBalance()).balance, 150_000);
  await backend.getTokenPurchaseSummary();
  const snapshot = (record) => ({
    room_name: record.room_name, purpose: record.purpose, amount: record.amount,
    admin_fee: record.admin_fee, created_at: record.created_at, photo: record.photo,
  });
  const edit = { room_name: "Lobi baru", purpose: "Lampu", amount: 15_000, admin_fee: 500, expected: snapshot(purchases[0]) };
  const updated = await backend.saveManualTokenPurchase(edit, "original");
  assert.equal((await backend.getTokenBalance()).balance, 155_500);
  assert.equal(updated.message_id, "wa-message");
  assert.equal(updated.sender, "Teknisi");
  assert.equal(updated.group_id, "group");
  assert.equal(updated.photo, "old.jpg");
  assert.equal(updated.created_at, "2026-01-01T00:00:30.000Z");
  assert.equal((await backend.getTokenPurchaseSummary()).totalAmount, 15_000);
  assert.equal(balanceRecord.adjustment_mode, true);
  await assert.rejects(backend.saveManualTokenPurchase(edit, "original"), (error) => error.statusCode === 409);

  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#fff" } }).png().toBuffer();
  await backend.saveManualTokenPurchase({
    room_name: "Kamar 1", purpose: "Isi listrik", amount: "10000", admin_fee: "1000",
    created_at: "2026-02-01T01:00:00.000Z", photo: `data:image/png;base64,${png.toString("base64")}`,
  });
  assert.equal((await backend.getTokenBalance()).balance, 144_500);
  assert.equal((await backend.getTokenPurchaseSummary()).count, 2);
  assert.equal(purchases[1].message_id, "");
  assert.equal(purchases[1].sender, "Input manual (admin)");
  await Promise.all([
    backend.saveManualTokenPurchase({ ...edit, expected: snapshot(purchases[0]), amount: 25_000, photo: `data:image/png;base64,${png.toString("base64")}` }, "original"),
    backend.topUpTokenBalance(10_000),
  ]);
  assert.equal((await backend.getTokenBalance()).balance, 144_500);
  assert.equal(purchases[0].photo, "replacement.png");
  assert.equal(purchases[0].message_id, "wa-message");
  await assert.rejects(backend.saveManualTokenPurchase({ ...edit, amount: -1 }, "original"), /Nominal/);
  await assert.rejects(backend.saveManualTokenPurchase({ ...edit, admin_fee: "" }, "original"), /Biaya admin/);
  await assert.rejects(backend.saveManualTokenPurchase({ ...edit, photo: "data:image/png;base64,YQ==" }, "original"), /Foto/);
  await assert.rejects(backend.saveManualTokenPurchase({ ...edit, created_at: "2026-02-30T00:00:00.000Z" }, "original"), /Waktu/);
  assert.equal((await backend.getTokenBalance()).balance, 144_500);
});

test("notifikasi saldo token mengirim rekap sekali saat saldo mencapai batas", async () => {
  assert.throws(() => normalizeTokenAlertConfig({ recipients: [{ id: "bukan-nomor" }] }), (e) => e.statusCode === 400);
  assert.throws(() => normalizeTokenAlertConfig({ threshold: -1 }), (e) => e.statusCode === 400);

  const records = {
    current: { id: "r1", key: "current", balance: 7_000_000, spent_at_credit: 0 },
    alert: null,
  };
  let purchases = [{ amount: 500_000, admin_fee: 1_900, created_at: "2026-12-01T00:00:00Z" }];
  const backend = new BotBackend({
    pb: {
      collection(name) {
        if (name === "bot_token_purchases") {
          return {
            async getFullList() { return purchases; },
            async getList() { return { items: purchases, totalPages: 1 }; },
          };
        }
        return {
          async getFirstListItem(filter) {
            const key = filter.match(/key="(\w+)"/)[1];
            if (records[key]) return records[key];
            const error = new Error("not found");
            error.status = 404;
            throw error;
          },
          async create(data) { return (records[data.key] = { id: `id-${data.key}`, ...data }); },
          async update(id, data) {
            const key = Object.keys(records).find((k) => records[k]?.id === id);
            return (records[key] = { ...records[key], ...data });
          },
        };
      },
    },
    async ensurePocketBaseAuth() {},
  });
  const sent = [];
  backend.botService = async (path, options) => {
    sent.push({ path, body: JSON.parse(options.body) });
    return { ok: true };
  };

  await backend.writeTokenAlert(normalizeTokenAlertConfig({
    enabled: true,
    threshold: 6_000_000,
    recipients: [{ id: "628123456789@c.us", name: "Admin" }],
  }));

  // saldo 7.000.000 - 501.900 masih di atas batas
  assert.equal((await backend.checkTokenAlert()).sent, 0);

  purchases = [{ amount: 1_000_000, admin_fee: 1_900, created_at: "2026-12-02T00:00:00Z" }];
  records.current.balance = 6_500_000; // sisa 5.498.100
  assert.equal((await backend.checkTokenAlert()).sent, 1);
  assert.equal(sent[0].path, "/bot/send-document");
  assert.equal(sent[0].body.chatId, "628123456789@c.us");
  assert.match(sent[0].body.filename, /\.xlsx$/);
  assert.match(sent[0].body.caption, /5\.498\.100/);
  assert.equal(Buffer.from(sent[0].body.base64, "base64").subarray(0, 2).toString(), "PK");

  assert.equal((await backend.checkTokenAlert()).sent, 0);
  assert.equal(sent.length, 1);

  records.current.balance = 9_000_000; // top up -> alert dibuka kembali
  assert.equal((await backend.checkTokenAlert()).sent, 0);
  assert.equal((await backend.getTokenAlert()).notified, false);
});

test("ticket export pages through all matching records with active filters", async () => {
  const requests = [];
  const backend = new BotBackend({
    pb: {
      collection(name) {
        assert.equal(name, "bot_tickets");
        return {
          async getList(page, perPage, options) {
            requests.push({ page, perPage, options });
            return {
              totalPages: 2,
              items: [{ id: `record-${page}`, ticket_id: `tkt122026${page}` }],
            };
          },
        };
      },
    },
    async ensurePocketBaseAuth() {},
  });

  const tickets = await backend.listTicketsForExport({
    query: "AC bocor",
    status: "DIKERJAKAN",
    type: "COMPLAIN",
  });

  assert.deepEqual(requests.map(({ page }) => page), [1, 2]);
  assert.ok(requests.every(({ perPage }) => perPage === 200));
  assert.ok(requests.every(({ options }) => options.sort === "-created_at"));
  assert.ok(requests.every(({ options }) => /status = "DIKERJAKAN"/.test(options.filter)));
  assert.ok(requests.every(({ options }) => /type = "COMPLAIN"/.test(options.filter)));
  assert.ok(requests.every(({ options }) => /content ~ "AC"/.test(options.filter)));
  assert.deepEqual(tickets.map((ticket) => ticket.ticket_id), ["tkt1220261", "tkt1220262"]);
});

test("ticket photo proxy fetches only files attached to the requested ticket", async (t) => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
      status: 200,
      headers: { "content-type": "image/jpeg" },
    });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const backend = new BotBackend({
    pb: {
      authStore: { token: "pocketbase-token" },
      files: {
        getURL(record, fileName) {
          return `http://pocketbase:8090/api/files/bot_tickets/${record.id}/${fileName}`;
        },
      },
      collection(name) {
        assert.equal(name, "bot_tickets");
        return {
          async getFirstListItem() {
            return {
              id: "record-id",
              ticket_id: "tkt1220261",
              photos: ["initial.jpg", "progress.jpg"],
              progress_updates: JSON.stringify([{
                kind: "progress",
                photos: ["progress.jpg"],
              }]),
            };
          },
        };
      },
    },
    async ensurePocketBaseAuth() {},
  });

  const photo = await backend.getTicketPhoto(
    "tkt1220261",
    "/pb/api/files/bot_tickets/record-id/initial.jpg",
  );
  const rejectedPhoto = await backend.getTicketPhoto(
    "tkt1220261",
    "https://untrusted.example/secret.jpg",
  );

  assert.equal(photo.contentType, "image/jpeg");
  assert.deepEqual([...photo.bytes], [0xff, 0xd8, 0xff]);
  assert.equal(rejectedPhoto, null);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "http://pocketbase:8090/api/files/bot_tickets/record-id/initial.jpg");
  assert.equal(requests[0].options.headers.Authorization, "pocketbase-token");
});

test("backend accepts the reset action for stale WhatsApp sessions", async (t) => {
  const originalFetch = globalThis.fetch;
  let requestUrl = "";
  globalThis.fetch = async (url, options) => {
    requestUrl = String(url);
    assert.equal(options.method, "POST");
    return new Response(JSON.stringify({ state: "AUTH_REQUIRED" }), { status: 200 });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const result = await new BotBackend({}).control("reset");

  assert.equal(new URL(requestUrl).pathname, "/bot/reset");
  assert.equal(result.ok, true);
  assert.equal(result.state, "AUTH_REQUIRED");
});

test("dashboard ticket meneruskan identitas admin dan melaporkan kegagalan layanan bot", async () => {
  const backend = new BotBackend({});
  let payload;
  backend.statsCache = { old: true };
  backend.publicTicketStatsCache = { old: true };
  backend.botService = async (path, options) => {
    assert.equal(path, "/bot/tickets/dashboard-update");
    payload = JSON.parse(options.body);
    return { ok: true };
  };
  await backend.updateTicketFromDashboard({ ticketId: "tkt1", author: "palsu" }, "admin-asli");
  assert.equal(payload.author, "admin-asli");
  assert.equal(backend.statsCache, null);
  assert.equal(backend.publicTicketStatsCache, null);

  backend.botService = async () => ({ ok: false, error: "bot offline", offline: true });
  await assert.rejects(backend.updateTicketFromDashboard({ ticketId: "tkt1" }, "admin"), (error) =>
    error.statusCode === 503 && error.message === "bot offline");
});

test("backend daftar dan simpan allowlist hanya untuk grup yang tersedia", async () => {
  const groups = [
    { id: "120363@g.us", name: "Engineering" },
    { id: "120364@g.us", name: "Guest Services" },
  ];
  const settings = { allowedGroupIds: ["120363@g.us"] };
  const backend = new BotBackend({});
  backend.listWhatsAppGroups = async () => groups;
  backend.getSettings = async () => settings;
  backend.saveSettings = async (patch) => Object.assign(settings, patch);

  assert.deepEqual(await backend.groupAccess(), {
    groups: [
      { ...groups[0], allowed: true },
      { ...groups[1], allowed: false },
    ],
    allowed_group_ids: ["120363@g.us"],
  });

  assert.deepEqual(await backend.listAllowedWhatsAppGroups(), [groups[0]]);
  assert.deepEqual(
    (await backend.saveAllowedGroups(["120364@g.us"])).allowed_group_ids,
    ["120364@g.us"],
  );
  await assert.rejects(backend.saveAllowedGroups(["unknown@g.us"]), {
    statusCode: 400,
  });
  await assert.rejects(backend.saveAllowedGroups(["not-a-group"]), {
    statusCode: 400,
  });
});

test("grup pengingat checklist harus termasuk grup yang diizinkan", async () => {
  const settings = { allowedGroupIds: ["120363@g.us", "120364@g.us"] };
  const backend = new BotBackend({});
  backend.getSettings = async () => settings;
  backend.saveSettings = async (patch) => Object.assign(settings, patch);
  const result = await backend.saveChecklistReminderGroups(["120363@g.us", "120364@g.us", "120363@g.us"]);
  assert.deepEqual(result.checklistReminderGroupIds, ["120363@g.us", "120364@g.us"]);
  await assert.rejects(backend.saveChecklistReminderGroups(["other@g.us"]), { statusCode: 400 });
  await assert.rejects(backend.saveChecklistReminderGroups(["not-a-group"]), { statusCode: 400 });
  assert.deepEqual((await backend.saveChecklistReminderGroups([])).checklistReminderGroupIds, []);
});

test("kontak admin token harus dipilih dari kontak atau daftar tersimpan", async () => {
  const settings = { allowedTokenSenderIds: ["628111@c.us"] };
  const backend = new BotBackend({});
  backend.listWhatsAppContacts = async () => [{ id: "628222@c.us", name: "Admin" }];
  backend.getSettings = async () => settings;
  backend.saveSettings = async (patch) => Object.assign(settings, patch);

  const saved = await backend.saveAllowedTokenSenders(["628111@c.us", "628222@c.us", "628222@c.us"]);
  assert.deepEqual(saved.allowedTokenSenderIds, ["628111@c.us", "628222@c.us"]);
  await assert.rejects(backend.saveAllowedTokenSenders(["628333@c.us"]), { statusCode: 400 });
  await assert.rejects(backend.saveAllowedTokenSenders(["628222@lid"]), { statusCode: 400 });
  assert.deepEqual((await backend.saveAllowedTokenSenders([])).allowedTokenSenderIds, []);
});
