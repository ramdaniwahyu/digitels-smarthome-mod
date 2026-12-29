import assert from "node:assert/strict";
import test from "node:test";

import { SmartHomeBackend } from "../backend/smarthome.js";

const room1br = { id: "a101", room_id: "1101", room_name: "A101", unit_type: "1BR" };
const room2br = { id: "b105", room_id: "1205", room_name: "B105", unit_type: "2BR" };
const roomPenthouse = { id: "e105", room_id: "1605", room_name: "E105", unit_type: "PENTHOUSE" };

test("katalog lampu default mengikuti tipe room saat katalog gateway belum tersedia", () => {
  const app = new SmartHomeBackend();

  app.applyRoomLampProfile(room1br);
  assert.equal(app.lampProfile, "1BR");
  assert.equal(app.lamps.length, 16);
  assert.equal(app.lampGroups.length, 5);
  assert.equal(app.lamps[0].name, "Living Track");
  assert.ok(app.lamps.every((lamp) => lamp.alias && Number.isInteger(lamp.id)));

  app.applyRoomLampProfile(room2br);
  assert.equal(app.lampProfile, "2BR");
  assert.equal(app.lamps.length, 28);
  assert.equal(app.lampGroups.length, 7);
  assert.equal(app.lamps[0].name, "Entrance");

  app.applyRoomLampProfile(roomPenthouse);
  assert.equal(app.lampProfile, "2BR");
  assert.equal(app.lamps.length, 28);
});

test("katalog gateway tidak saling menimpa antar room", () => {
  const app = new SmartHomeBackend();
  app.config.rooms = [room1br, room2br];
  app.config.selectedRoomId = room1br.id;

  // gateway room 1BR publish katalog 16 lampu
  const catalog1br = app.buildLampCatalogFromGateway(
    Array.from({ length: 16 }, (_, index) => ({
      id: index,
      name: `Lamp ${index}`,
      alias: `Alias${index}`,
      group: index % 5,
      order: index,
      assigned: true,
      state: index === 0 ? 255 : 0,
    }))
  );
  app.roomLampCatalog[room1br.id] = { profile: "1BR", groups: ["Living Room"], lamps: catalog1br };
  app.applyRoomLampProfile(room1br);
  assert.equal(app.lamps.length, 16);

  // gateway room 2BR publish katalog 28 lampu - tidak boleh menimpa room 1BR
  const catalog2br = app.buildLampCatalogFromGateway(
    Array.from({ length: 28 }, (_, index) => ({
      id: index,
      name: `Lamp ${index}`,
      alias: `Alias${index}`,
      group: index % 7,
      order: index,
      assigned: true,
      state: 0,
    }))
  );
  app.roomLampCatalog[room2br.id] = { profile: "2BR", groups: ["Living"], lamps: catalog2br };
  app.applyRoomLampProfile(room1br);
  assert.equal(app.lamps.length, 16, "katalog room lain tidak boleh replaces katalog room aktif");

  app.applyRoomLampProfile(room2br);
  assert.equal(app.lamps.length, 28, "ganti room -> katalog ikut ganti");
  assert.equal(app.lampProfile, "2BR");
});

test("katalog cache dengan profil berbeda tidak dipakai untuk room terpilih", () => {
  const app = new SmartHomeBackend();
  const catalog1br = app.buildLampCatalogFromGateway(
    Array.from({ length: 16 }, (_, id) => ({ id, name: `1BR ${id}` }))
  );
  const catalog2br = app.buildLampCatalogFromGateway(
    Array.from({ length: 28 }, (_, id) => ({ id, name: `2BR ${id}` }))
  );
  app.roomLampCatalog[room1br.id] = { profile: "2BR", groups: ["Living"], lamps: catalog2br };
  app.roomLampCatalog[room2br.id] = { profile: "1BR", groups: ["Living Room"], lamps: catalog1br };

  app.applyRoomLampProfile(room1br);
  assert.equal(app.lampProfile, "1BR");
  assert.equal(app.lamps.length, 16);
  assert.equal(app.lampGroups.length, 5);
  assert.equal(app.lamps[0].name, "Living Track");

  app.applyRoomLampProfile(room2br);
  assert.equal(app.lampProfile, "2BR");
  assert.equal(app.lamps.length, 28);
  assert.equal(app.lampGroups.length, 7);
  assert.equal(app.lamps[0].name, "Entrance");
});

test("katalog gateway dengan profil salah ditolak untuk tipe room", () => {
  const app = new SmartHomeBackend();
  app.config.rooms = [{ ...room1br, base_topic: "wrart/1101" }];
  app.config.selectedRoomId = room1br.id;
  app.applyRoomLampProfile(app.config.rooms[0]);
  app.persistRoomLampCatalog = async () => {};
  const lamps = Array.from({ length: 28 }, (_, id) => ({ id, name: `2BR ${id}` }));

  app.handleMqttMessage(
    "wrart/1101/state/lamp/catalog",
    JSON.stringify({ profile: "2BR", groups: ["Living"], lamps })
  );

  assert.equal(app.roomLampCatalog[room1br.id], undefined);
  assert.equal(app.lamps.length, 16);
  assert.equal(app.lampProfile, "1BR");
  assert.ok(app.logs.some((log) => log.message === "Katalog lampu gateway tidak cocok dengan tipe unit"));
});

test("katalog tetap kosong jika room tidak memiliki tipe unit", () => {
  const app = new SmartHomeBackend();

  app.applyRoomLampProfile({ id: "a101", room_id: "1101", room_name: "A101" });
  assert.equal(app.lampProfile, "");
  assert.deepEqual(app.lamps, []);
  assert.deepEqual(app.lampGroups, []);
});

test("katalog gateway disimpan ke collection PocketBase per room", async () => {
  const app = new SmartHomeBackend();
  let saved;
  app.ensurePocketBaseAuth = async () => true;
  app.ensurePocketBaseCollections = async () => {};
  app.upsertPocketBaseRecord = async (...args) => { saved = args; };

  const catalog = {
    profile: "1BR",
    groups: ["Living"],
    lamps: [{ id: 1, name: "Lampu aktual", value: 255 }],
  };
  await app.persistRoomLampCatalog(room1br, catalog);

  assert.equal(saved[0], "room_lamp_catalogs");
  assert.equal(saved[1], room1br.id);
  assert.equal(saved[2].room_id, room1br.room_id);
  assert.deepEqual(saved[2].groups, catalog.groups);
  assert.deepEqual(saved[2].lamps, catalog.lamps);
  assert.ok(saved[2].updated_at);
});

test("daftar room membaca record PocketBase dan memetakan room_id ke room_short", async () => {
  const app = new SmartHomeBackend();
  const records = [{
    id: "pocketbase-record-id",
    local_id: "b105",
    room_id: "1205",
    room_name: "B105",
    aes_key: "AABB",
    unit_type: "2BR",
    lamp_count: 28,
    group_count: 7,
  }];
  app.pb = {
    collection(name) {
      assert.equal(name, "rooms");
      return { getFullList: async () => records };
    },
  };
  app.ensurePocketBaseAuth = async () => true;
  app.ensurePocketBaseCollections = async () => {};

  const rooms = await app.dbReadRooms();

  assert.equal(rooms.length, 1);
  assert.equal(rooms[0].room_name, "B105");
  assert.equal(rooms[0].room_short, "1205");
  assert.equal(rooms[0].aes_key, "AABB");
  assert.equal(rooms[0].unit_type, "2BR");
});

test("gagal membaca PocketBase tidak disamarkan sebagai daftar room kosong", async () => {
  const app = new SmartHomeBackend();
  app.pb = {
    collection() {
      return { getFullList: async () => { throw new Error("PocketBase unavailable"); } };
    },
  };
  app.ensurePocketBaseAuth = async () => true;
  app.ensurePocketBaseCollections = async () => {};

  await assert.rejects(app.dbReadRooms(), /PocketBase unavailable/);
});

test("edit room memakai ID record PocketBase, bukan local_id", async () => {
  const app = new SmartHomeBackend();
  const record = {
    id: "pocketbase-record-id",
    local_id: "b105",
    room_id: "1205",
    room_name: "B105",
    room_short: "1205",
    meter_number: "meter-old",
    aes_key: "AABB",
  };
  let updatedId = "";
  let updatedRecord;
  app.pb = {
    collection() {
      return {
        update: async (id, data) => {
          updatedId = id;
          updatedRecord = data;
          Object.assign(record, data);
          return record;
        },
      };
    },
  };
  app.readPocketBaseRoomRecords = async () => [record];
  app.mirrorPocketBaseRoomsToLocal = async () => {};

  await app.dbUpdateRoom("B105", {
    room_name: "B105",
    room_short: "1206",
    meter_id: "meter-new",
    unit_type: "1br",
  });

  assert.equal(updatedId, "pocketbase-record-id");
  assert.equal(updatedRecord.room_id, "1206");
  assert.equal(updatedRecord.meter_number, "meter-new");
  assert.equal(updatedRecord.unit_type, "1BR");
});

test("buat room menyimpan tipe unit ke PocketBase", async () => {
  const app = new SmartHomeBackend();
  let createdRecord;
  app.pb = {
    collection() {
      return { create: async (record) => { createdRecord = record; } };
    },
  };
  app.readPocketBaseRoomRecords = async () => [];
  app.applyPocketBaseRoomsToRuntime = async () => {};

  await app.dbCreateRoom({
    room_name: "C201",
    room_short: "2201",
    meter_id: "meter-201",
    unit_type: "2br",
  });

  assert.equal(createdRecord.room_name, "C201");
  assert.equal(createdRecord.unit_type, "2BR");
});
