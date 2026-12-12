import assert from "node:assert/strict";
import test from "node:test";

import { BotStore } from "../src/store.js";
import { BOT_CONFIG } from "../src/commands.js";

test("nextTicketId starts at 1 using the requested tktMMYYYYN format", async () => {
  const store = new BotStore();
  store.listTickets = async () => [];

  assert.equal(
    await store.nextTicketId("COMPLAIN", new Date("2026-12-11T00:00:00Z"), "Asia/Makassar"),
    "tkt1220261",
  );
});

test("nextTicketId increments the monthly sequence across ticket types", async () => {
  const store = new BotStore();
  store.listTickets = async () => [
    { ticket_id: "tkt1220261" },
    { ticket_id: "TKT1220263" },
    { ticket_id: "tkt1120269" },
    { ticket_id: "CMP-2026-0008" },
    { ticket_id: "tkt122026invalid" },
  ];

  assert.equal(
    await store.nextTicketId("REPORT", new Date("2026-12-11T00:00:00Z"), "Asia/Makassar"),
    "tkt1220264",
  );
});

test("nextTicketId resets sequence when local month changes", async () => {
  const store = new BotStore();
  store.listTickets = async () => [{ ticket_id: "tkt1220269" }];

  assert.equal(
    await store.nextTicketId("COMPLAIN", new Date("2026-12-31T17:00:00Z"), "Asia/Makassar"),
    "tkt0120271",
  );
});

test("ensureScheduleRun returns the existing record after a unique-key race", async () => {
  const store = new BotStore();
  const existing = { id: "run-record", run_key: "schedule-1:2026-03-15T02:00:00.000Z" };
  let lookups = 0;
  store.findScheduleRun = async () => {
    lookups += 1;
    return lookups === 1 ? null : existing;
  };
  store.pb = {
    collection() {
      return {
        async create() {
          const error = new Error("unique index conflict");
          error.status = 400;
          throw error;
        },
      };
    },
  };

  assert.equal((await store.ensureScheduleRun({ run_key: existing.run_key })).id, existing.id);
});

test("ensureCollection surfaces PocketBase lookup failures instead of creating a duplicate collection", async () => {
  const store = new BotStore();
  let createCalled = false;
  store.pb = {
    collections: {
      async getOne() {
        throw new Error("PocketBase unavailable");
      },
      async create() {
        createCalled = true;
      },
    },
  };

  await assert.rejects(store.ensureCollection("bot_schedule_runs", []), /PocketBase unavailable/);
  assert.equal(createCalled, false);
});

test("createTicket uploads multiple photos into the PocketBase multi-file field", async () => {
  const store = new BotStore();
  let payload;
  store.pb = {
    collection() {
      return {
        async create(data) {
          payload = data;
          return {
            id: "record-id",
            ticket_id: "tkt1220261",
            content: "AC bocor",
            photos: ["stored-photo-1.jpg", "stored-photo-2.jpg"],
          };
        },
      };
    },
  };
  const firstPhotoBytes = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);
  const secondPhotoBytes = Buffer.from([0xff, 0xd8, 0xff, 4, 5, 6]);

  const ticket = await store.createTicket({
    ticket_id: "tkt1220261",
    content: "AC bocor",
    photos: [
      { data: firstPhotoBytes, mimeType: "image/jpeg" },
      { data: secondPhotoBytes, mimeType: "image/jpeg" },
    ],
  });

  assert.ok(payload instanceof FormData);
  assert.equal(payload.get("ticket_id"), "tkt1220261");
  assert.equal(payload.get("content"), "AC bocor");
  const uploadedPhotos = payload.getAll("photos");
  assert.equal(uploadedPhotos.length, 2);
  assert.match(uploadedPhotos[0].name, /^tkt1220261-[\da-f-]+\.jpg$/i);
  assert.equal(uploadedPhotos[0].type, "image/jpeg");
  assert.deepEqual(Buffer.from(await uploadedPhotos[0].arrayBuffer()), firstPhotoBytes);
  assert.deepEqual(Buffer.from(await uploadedPhotos[1].arrayBuffer()), secondPhotoBytes);
  assert.deepEqual(ticket.photos, ["stored-photo-1.jpg", "stored-photo-2.jpg"]);
});

test("createTokenPurchase prevents the same WhatsApp message from being stored twice", async () => {
  const store = new BotStore();
  const records = [];
  store.pb = {
    collection() {
      return {
        async getFirstListItem() {
          if (records.length) return records[0];
          const error = new Error("not found");
          error.status = 404;
          throw error;
        },
        async create(purchase) {
          const record = { id: "token-record", ...purchase };
          records.push(record);
          return record;
        },
      };
    },
  };
  const purchase = {
    room_name: "Kamar 203",
    amount: 20_000,
    purpose: "Isi token AC",
    message_id: "wa-message-1",
  };

  const created = await store.createTokenPurchase(purchase);
  const duplicate = await store.createTokenPurchase(purchase);

  assert.equal(created.created, true);
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.purchase.id, "token-record");
  assert.equal(records.length, 1);
});

test("createTokenPurchase uploads the attached receipt photo to PocketBase", async () => {
  const store = new BotStore();
  let payload;
  store.pb = {
    collection() {
      return {
        async getFirstListItem() {
          const error = new Error("not found");
          error.status = 404;
          throw error;
        },
        async create(data) {
          payload = data;
          return { id: "token-record", room_name: "Kamar 203", photo: "receipt.jpg" };
        },
      };
    },
  };
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);

  await store.createTokenPurchase({
    room_name: "Kamar 203",
    amount: 20_000,
    purpose: "Isi token",
    message_id: "wa-photo-1",
    photo: { data: bytes, mimeType: "image/jpeg" },
  });

  assert.ok(payload instanceof FormData);
  assert.equal(payload.get("room_name"), "Kamar 203");
  assert.equal(payload.get("amount"), "20000");
  const photo = payload.get("photo");
  assert.equal(photo.type, "image/jpeg");
  assert.match(photo.name, /^token-purchase-[\da-f-]+\.jpg$/i);
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), bytes);
});
test("createTicket without a photo keeps the JSON PocketBase payload", async () => {
  const store = new BotStore();
  let payload;
  store.pb = {
    collection() {
      return {
        async create(data) {
          payload = data;
          return { id: "record-id", ticket_id: data.ticket_id, content: data.content };
        },
      };
    },
  };

  await store.createTicket({ ticket_id: "tkt1220262", content: "Lampu mati" });

  assert.deepEqual(payload, { ticket_id: "tkt1220262", content: "Lampu mati" });
});

test("attachPhotoToTicket appends a photo to an existing PocketBase multi-file field", async () => {
  const store = new BotStore();
  const existing = { id: "record-id", ticket_id: "tkt1220263", photos: ["existing.png"] };
  let payload;
  store.findTicket = async () => existing;
  store.pb = {
    collection() {
      return {
        async update(id, data) {
          assert.equal(id, "record-id");
          payload = data;
          return { ...existing, photos: [...existing.photos, "stored-photo.png"] };
        },
      };
    },
  };

  const updated = await store.attachPhotoToTicket("tkt1220263", {
    data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    mimeType: "image/png",
  });

  assert.ok(payload instanceof FormData);
  assert.match(payload.get("photos+").name, /^tkt1220263-[\da-f-]+\.png$/i);
  assert.deepEqual(updated.photos, ["existing.png", "stored-photo.png"]);
});

test("attachPhotoToTicket refuses photos after the supported documentation limit", async () => {
  const store = new BotStore();
  store.findTicket = async () => ({
    id: "record-id",
    photos: Array.from({ length: BOT_CONFIG.MAX_TICKET_PHOTOS }, (_, index) => `photo-${index}.jpg`),
  });
  store.pb = { collection() { throw new Error("should not update"); } };

  assert.equal(
    await store.attachPhotoToTicket("tkt1220264", {
      data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      mimeType: "image/png",
    }),
    null,
  );
});

test("createTicketUpdate stores progress photos and tracks later album images on that update", async () => {
  const store = new BotStore();
  let current = {
    id: "record-id",
    ticket_id: "tkt1220267",
    photos: ["initial.jpg"],
    progress_updates: [],
  };
  store.findTicket = async () => current;
  store.pb = {
    collection() {
      return {
        async update(id, payload) {
          assert.equal(id, "record-id");
          assert.ok(payload instanceof FormData);
          const progressUpdates = JSON.parse(payload.get("progress_updates"));
          const uploadedPhotos = payload.getAll("photos+");
          current = {
            ...current,
            photos: [...current.photos, ...uploadedPhotos.map((file) => file.name)],
            progress_updates: progressUpdates,
          };
          return current;
        },
      };
    },
  };

  const firstPhoto = { data: Buffer.from([0xff, 0xd8, 0xff, 1]), mimeType: "image/jpeg" };
  const secondPhoto = { data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), mimeType: "image/png" };
  const created = await store.createTicketUpdate("tkt1220267", {
    note: "Filter AC dibersihkan",
    author: "Budi",
    author_phone: "628123",
    group_id: "120363@g.us",
    created_at: "2026-12-11 20:00:00",
    photos: [firstPhoto],
  });
  const updateId = created.progress_updates[0].id;
  const appended = await store.attachPhotoToTicketUpdate("tkt1220267", updateId, secondPhoto);

  assert.equal(appended.photos.length, 3);
  assert.equal(appended.progress_updates[0].note, "Filter AC dibersihkan");
  assert.equal(appended.progress_updates[0].photos.length, 2);
  assert.match(appended.progress_updates[0].photos[0], /^tkt1220267-[\da-f-]+\.jpg$/i);
  assert.match(appended.progress_updates[0].photos[1], /^tkt1220267-[\da-f-]+\.png$/i);
});

test("createTicketUpdate stores the photo filename returned by PocketBase", async () => {
  const store = new BotStore();
  let current = {
    id: "record-id",
    ticket_id: "tkt1220269",
    photos: ["initial.jpg"],
    progress_updates: [],
  };
  let updateCount = 0;
  store.findTicket = async () => current;
  store.pb = {
    collection() {
      return {
        async update(id, payload) {
          assert.equal(id, "record-id");
          updateCount += 1;
          if (payload instanceof FormData) {
            const file = payload.get("photos+");
            current = {
              ...current,
              photos: [...current.photos, `stored_${file.name}`],
              progress_updates: JSON.parse(payload.get("progress_updates")),
            };
          } else {
            current = {
              ...current,
              progress_updates: JSON.parse(payload.progress_updates),
            };
          }
          return current;
        },
      };
    },
  };

  const created = await store.createTicketUpdate("tkt1220269", {
    note: "Filter AC dibersihkan",
    photos: [{ data: Buffer.from([0xff, 0xd8, 0xff, 1]), mimeType: "image/jpeg" }],
  });

  assert.equal(updateCount, 2);
  assert.equal(created.progress_updates[0].photos.length, 1);
  assert.match(created.progress_updates[0].photos[0], /^stored_tkt1220269-[\da-f-]+\.jpg$/i);
  assert.ok(created.photos.includes(created.progress_updates[0].photos[0]));
});

test("completeTicket stores status, resolution, completion metadata, and photo atomically", async () => {
  const store = new BotStore();
  let current = {
    id: "record-id",
    ticket_id: "tkt1220268",
    photos: ["initial.jpg"],
    progress_updates: [],
  };
  let payload;
  store.findTicket = async () => current;
  store.pb = {
    collection() {
      return {
        async update(id, data) {
          assert.equal(id, "record-id");
          payload = data;
          const progressUpdates = JSON.parse(data.get("progress_updates"));
          const uploadedPhoto = data.get("photos+");
          current = {
            ...current,
            status: data.get("status"),
            closed_at: data.get("closed_at"),
            updated_at: data.get("updated_at"),
            updated_by: data.get("updated_by"),
            resolution: data.get("resolution"),
            photos: [...current.photos, uploadedPhoto.name],
            progress_updates: progressUpdates,
          };
          return current;
        },
      };
    },
  };

  const completed = await store.completeTicket("tkt1220268", {
    note: "Kompresor diganti",
    author: "Budi",
    author_phone: "628123",
    group_id: "120363@g.us",
    created_at: "2026-12-11 20:00:00",
    photos: [{ data: Buffer.from([0xff, 0xd8, 0xff, 1]), mimeType: "image/jpeg" }],
  });

  assert.ok(payload instanceof FormData);
  assert.equal(completed.status, "SELESAI");
  assert.equal(completed.resolution, "Kompresor diganti");
  assert.equal(completed.progress_updates[0].kind, "completion");
  assert.equal(completed.progress_updates[0].note, "Kompresor diganti");
  assert.equal(completed.progress_updates[0].photos.length, 1);
  assert.equal(completed.photos.length, 2);
});

test("listTickets includes legacy photo fields and new multi-file fields", async () => {
  const store = new BotStore();
  store.pb = {
    collection() {
      return {
        async getFullList() {
          return [{
            id: "record-id",
            ticket_id: "tkt1220265",
            photo: "legacy.jpg",
            photos: ["first.png", "second.webp"],
          }];
        },
      };
    },
  };

  const [ticket] = await store.listTickets();

  assert.equal(ticket.photo, "legacy.jpg");
  assert.deepEqual(ticket.photos, ["first.png", "second.webp", "legacy.jpg"]);
});
