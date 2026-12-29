import assert from "node:assert/strict";
import test from "node:test";

import { filterElectricityRooms, normalizeElectricityRoom, compareElectricityRooms } from "../src/features/electricity.js";
import { renderElectricityPage } from "../src/features/electricityPage.js";

const ui = {
  brandLogo: () => "",
  icon: (name) => `<i>${name}</i>`,
  escapeHtml: (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"),
};

test("urutan lokasi KWH: depan, tengah, belakang; atas sebelum bawah", () => {
  const locations = ["BELAKANG 1 ATAS", "TENGAH 2 BAWAH", "DEPAN 10 ATAS", "DEPAN 2 BAWAH", "DEPAN 2 ATAS", "", "TENGAH 1 BAWAH", "DEPAN 1 BAWAH", "BELAKANG 1 BAWAH"];
  const sorted = locations
    .map((kwh_location, i) => ({ kwh_location, room_name: `R${i}` }))
    .sort(compareElectricityRooms)
    .map((room) => room.kwh_location);
  assert.deepEqual(sorted, ["DEPAN 1 BAWAH", "DEPAN 2 ATAS", "DEPAN 2 BAWAH", "DEPAN 10 ATAS", "TENGAH 1 BAWAH", "TENGAH 2 BAWAH", "BELAKANG 1 ATAS", "BELAKANG 1 BAWAH", ""]);
});

test("normalisasi electricity tidak menambahkan nilai placeholder", () => {
  const room = normalizeElectricityRoom({ room_name: "A101" });

  assert.equal(room.kwh_location, "");
  assert.equal(room.ats_location, "");
  assert.equal(room.remaining_kwh, "");
  assert.equal(room.condition, "");
});

test("daftar electricity kosong tetap kosong dan data diurutkan dari record yang diterima", () => {
  assert.deepEqual(filterElectricityRooms([]), []);
  assert.deepEqual(
    filterElectricityRooms([{ room_name: "A10" }, { room_name: "A2" }]).map((room) => room.room_name),
        ["A2", "A10"],
      );
});

test("pencarian beberapa room sekaligus menampilkan semuanya", () => {
  const rooms = [
    { room_name: "A101" },
    { room_name: "D107" },
    { room_name: "B201" },
  ];
  const names = (query) => filterElectricityRooms(rooms, query).map((room) => room.room_name);
  assert.deepEqual(names("D107 A101"), ["D107", "A101"]);
  assert.deepEqual(names("a101, b201"), ["A101", "B201"]);
  assert.deepEqual(names("A101"), ["A101"]);
});

test("pencarian electricity memilih satu jenis data dan ringkasan selalu di atas", () => {
  const state = {
    electricityRooms: [{ room_name: "D107" }],
    electricityQuery: "D107",
    tokenPublic: {
      summary: { count: 3 },
      purchases: [{ room_name: "A101" }],
      pagination: { page: 1, totalPages: 2 },
    },
    electricitySearchDrafts: { kwh: "D107\nA101", token: "A101" },
  };
  const render = (mode) => renderElectricityPage({ state: { ...state, electricitySearchMode: mode }, ui, plannerHtml: "<section>Planner KWH</section>" });
  const room = render("room");
  assert.ok(room.indexOf("token-tiles") < room.indexOf("data-electricity-search"));
  assert.match(room, /1 room ditemukan/);
  assert.doesNotMatch(room, /Planner KWH|Daftar Token/);

  const token = render("token");
  assert.match(token, /value="token" selected/);
  assert.match(token, /value="A101"/);
  assert.match(token, /Daftar Token/);
  assert.match(token, /data-token-public-page="2"/);
  assert.doesNotMatch(token, /data-token-public-search-form|Planner KWH|1 room ditemukan/);
  assert.equal((token.match(/class="token-tiles"/g) || []).length, 1);

  const kwh = render("kwh");
  assert.match(kwh, /value="kwh" selected/);
  assert.match(kwh, /D107\nA101<\/textarea>/);
  assert.match(kwh, /Planner KWH/);
  assert.doesNotMatch(kwh, /Daftar Token|1 room ditemukan/);
});
