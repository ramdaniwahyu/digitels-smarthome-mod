import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  DEFAULT_PROFILE_ID,
  LAMP_PROFILES,
  normalizeProfileId,
  profileForUnitType,
  profileGroupCount,
  profileGroups,
  profileLampCount,
  profileLamps,
} from "../backend/shared/lamp-catalog.js";
import { UNIT_TYPE_BY_ROOM } from "../backend/shared/unit-types.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const firmwareFile = path.join(repoRoot, "components", "common_protocol", "lamp_catalog.c");
const unitTypesFile = path.join(here, "..", "backend", "data", "unit-types.json");
const roomsSourceFile = path.join(here, "..", "backend", "generate-rooms.cjs");
const inventoryFile = path.join(repoRoot, "Room Inventory - Unit Type.txt");

function readFirmwareCatalog() {
  const source = fs.readFileSync(firmwareFile, "utf8");
  // branched: #if CONFIG_DIGITELS_ROOM_PROFILE_1BR ... #else ... #endif
  const branchStart = source.indexOf("#if CONFIG_DIGITELS_ROOM_PROFILE_1BR");
  const elseStart = source.indexOf("#else", branchStart);
  const endifStart = source.indexOf("#endif", elseStart);
  if (branchStart < 0 || elseStart < 0 || endifStart < 0) {
    throw new Error("lamp_catalog.c: cabang 1BR/2BR tidak ditemukan");
  }

  const parseBranch = (rawBlock) => {
    // buang komentar baris supaya angka di dalam komentar tidak ikut ter-parse
    const block = rawBlock.replace(/\/\/[^\n]*/g, "");
    const catalogBlock = block.match(/s_lamp_catalog\s*\[[^\]]*\]\s*=\s*\{([\s\S]*?)\n\};/);
    const orderBlock = block.match(/s_active_lamp_order\s*\[\]\s*=\s*\{([\s\S]*?)\n\};/);
    const groupBlock = block.match(/s_group_names\s*\[[^\]]*\]\s*=\s*\{([\s\S]*?)\n\};/);
    if (!catalogBlock || !orderBlock || !groupBlock) throw new Error("lamp_catalog.c: blok tidak lengkap");

    const lamps = [...catalogBlock[1].matchAll(/\{\s*(\d+)\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*(\d+)\s*\}/g)].map(
      (match) => ({
        id: Number(match[1]),
        name: match[2],
        alias: match[3],
        group: Number(match[4]),
      })
    );
    const order = [...orderBlock[1].matchAll(/(\d+)/g)].map((match) => Number(match[1]));
    const groups = [...groupBlock[1].matchAll(/"([^"]*)"/g)].map((match) => match[1]);
    return { lamps, order, groups };
  };

  return {
    "1BR": parseBranch(source.slice(branchStart, elseStart)),
    "2BR": parseBranch(source.slice(elseStart, endifStart)),
  };
}

test("katalog website sinkron dengan firmware lamp_catalog.c", () => {
  const firmware = readFirmwareCatalog();

  for (const profileId of ["1BR", "2BR"]) {
    const expected = firmware[profileId];
    const actual = LAMP_PROFILES[profileId];

    assert.equal(actual.groups.length, expected.groups.length, `${profileId}: jumlah grup berbeda`);
    expected.groups.forEach((name, index) => {
      assert.equal(actual.groups[index], name, `${profileId}: nama grup ke-${index} berbeda`);
    });

    assert.equal(actual.lamps.length, expected.lamps.length, `${profileId}: jumlah lampu berbeda`);
    expected.lamps.forEach((firmwareLamp) => {
      const websiteLamp = actual.lamps.find((lamp) => lamp.id === firmwareLamp.id);
      assert.ok(websiteLamp, `${profileId}: lampu id ${firmwareLamp.id} tidak ada di website`);
      assert.equal(websiteLamp.name, firmwareLamp.name, `${profileId} id ${firmwareLamp.id}: nama berbeda`);
      assert.equal(websiteLamp.alias, firmwareLamp.alias, `${profileId} id ${firmwareLamp.id}: alias berbeda`);
      assert.equal(websiteLamp.group, firmwareLamp.group, `${profileId} id ${firmwareLamp.id}: group berbeda`);
    });

    // urutan navigasi harus sama dengan s_active_lamp_order
    const websiteOrder = [...actual.lamps].sort((a, b) => a.order - b.order).map((lamp) => lamp.id);
    assert.deepEqual(websiteOrder, expected.order, `${profileId}: urutan navigasi berbeda`);
  }
});

test("profil 1BR dan 2BR benar-benar berbeda", () => {
  assert.equal(profileLampCount("1BR"), 16);
  assert.equal(profileGroupCount("1BR"), 5);
  assert.equal(profileLampCount("2BR"), 28);
  assert.equal(profileGroupCount("2BR"), 7);

  const oneBedroom = new Set(profileLamps("1BR").map((lamp) => lamp.alias));
  const twoBedroom = new Set(profileLamps("2BR").map((lamp) => lamp.alias));

  // alias khusus 2BR tidak boleh muncul di katalog 1BR
  for (const alias of ["MBathCeil", "MBedCeil", "GBathCeil", "GBedCeil", "SymphonyGuestBedroom"]) {
    assert.ok(!oneBedroom.has(alias), `alias 2BR "${alias}" bocor ke katalog 1BR`);
    assert.ok(twoBedroom.has(alias), `alias 2BR "${alias}" hilang dari katalog 2BR`);
  }

  // alias khusus 1BR tidak boleh muncul di katalog 2BR
  for (const alias of ["KitSymphony", "BedTrack", "BathCeil", "BathBlur"]) {
    assert.ok(oneBedroom.has(alias), `alias 1BR "${alias}" hilang dari katalog 1BR`);
    assert.ok(!twoBedroom.has(alias), `alias 1BR "${alias}" bocor ke katalog 2BR`);
  }
});

test("normalisasi tipe unit", () => {
  assert.equal(normalizeProfileId("1 BR"), "1BR");
  assert.equal(normalizeProfileId("1br"), "1BR");
  assert.equal(normalizeProfileId("2BR"), "2BR");
  assert.equal(normalizeProfileId(""), DEFAULT_PROFILE_ID);
  assert.equal(normalizeProfileId("ngawur"), DEFAULT_PROFILE_ID);
  assert.equal(profileForUnitType("1 BR"), "1BR");
  assert.equal(profileForUnitType("2 BR"), "2BR");
  assert.equal(profileForUnitType("PENTHOUSE"), DEFAULT_PROFILE_ID);
});

test("unit-types mencakup semua room dan cocok dengan data inventaris", () => {
  const unitTypes = UNIT_TYPE_BY_ROOM;

  // override opsional di backend/data harus sinkron dengan map bawaan
  if (fs.existsSync(unitTypesFile)) {
    const override = JSON.parse(fs.readFileSync(unitTypesFile, "utf8")).rooms;
    for (const [key, value] of Object.entries(override)) {
      assert.equal(unitTypes[key], value, `override unit-types.json tidak cocok dengan shared/unit-types.js (${key})`);
    }
  }

  // semua room di generate-rooms.cjs harus punya tipe unit
  const source = fs.readFileSync(roomsSourceFile, "utf8");
  const rooms = source
    .match(/const data = `([\s\S]*?)`;/)[1]
    .trim()
    .split("\n")
    .map((line) => {
      const [short, long] = line.split("/").map((part) => part.trim());
      return { short, long };
    });

  const missing = rooms.filter((room) => !unitTypes[room.short.toLowerCase()]);
  assert.deepEqual(missing, [], "ada room tanpa tipe unit di unit-types");

  // cocokkan dengan file inventaris di repo
  const inventory = new Map();
  let section = "";
  for (const line of fs.readFileSync(inventoryFile, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("TIPE:")) {
      section = trimmed.replace("TIPE:", "").trim();
      continue;
    }
    if (trimmed.startsWith("Unit (Kode/Nama)")) continue;
    const columns = trimmed.split("\t").map((column) => column.trim());
    if (columns.length < 2) continue;
    const code = columns[0].toUpperCase();
    const type = columns[1].replace(/\s+/g, "").toUpperCase();
    inventory.set(code, type);
    const long = (code.split("/")[1] || code).trim();
    if (long !== code) inventory.set(long, type);
  }

  for (const room of rooms) {
    const expected = inventory.get(room.short.toUpperCase()) || inventory.get(room.long.toUpperCase());
    if (!expected) continue;
    const actual = unitTypes[room.short.toLowerCase()];
    if (expected === "PENTHOUSE") {
      assert.equal(actual, "PENTHOUSE", `${room.short}: penthouse tidak terbaca`);
      continue;
    }
    assert.equal(actual, expected, `${room.short}/${room.long}: tipe unit tidak cocok`);
  }

  const counts = Object.values(unitTypes).reduce((acc, value) => {
    acc[value] = (acc[value] || 0) + 1;
    return acc;
  }, {});
  assert.equal(counts["1BR"], 166, "jumlah unit 1BR");
  assert.equal(counts["2BR"], 38, "jumlah unit 2BR");
  assert.equal(counts.PENTHOUSE, 3, "jumlah unit penthouse");
});

test("grup 1BR memakai nama dari firmware", () => {
  assert.deepEqual(profileGroups("1BR"), ["Living Room", "Kitchen", "Balcony", "Bathroom", "Bedroom"]);
  assert.deepEqual(profileGroups("2BR"), ["Living", "Kitchen", "Balkon", "M.Bath", "M.Bed", "G.Bath", "G.Bed"]);
});
