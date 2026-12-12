import assert from "node:assert/strict";
import test from "node:test";

import { BotBackend, computeBotStats } from "../backend/features/bot.js";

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

test("token balance subtracts purchases and accepts top ups at any balance", async () => {
  let record = null;
  const purchases = [];
  const backend = new BotBackend({
    pb: {
      collection(name) {
        if (name === "bot_token_purchases") {
          return {
            async getFullList(options) {
              assert.equal(options.fields, "amount");
              return purchases;
            },
          };
        }
        assert.equal(name, "bot_token_balance");
        return {
          async getFirstListItem(filter) {
            assert.equal(filter, 'key="current"');
            if (record) return record;
            const error = new Error("not found");
            error.status = 404;
            throw error;
          },
          async create(data) {
            record = { id: "balance-record", ...data };
            return record;
          },
          async update(id, data) {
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
