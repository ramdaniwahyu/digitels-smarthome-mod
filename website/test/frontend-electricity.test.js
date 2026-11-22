import assert from "node:assert/strict";
import test from "node:test";

import { filterElectricityRooms, normalizeElectricityRoom } from "../src/features/electricity.js";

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
