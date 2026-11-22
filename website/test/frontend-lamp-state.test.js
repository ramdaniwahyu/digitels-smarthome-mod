import assert from "node:assert/strict";
import test from "node:test";

import {
  mergeBackendLamps,
} from "../src/features/lampState.js";

test("mergeBackendLamps hanya menampilkan lampu milik room terpilih", () => {
  // backend kirim katalog gateway untuk room 1BR (16 lampu)
  const gatewayCatalog = Array.from({ length: 16 }, (_, index) => ({
    id: index,
    name: `Lamp ${index}`,
    alias: `Alias${index}`,
    group: index % 5,
    order: index,
    assigned: true,
    state: 0,
  }));

  const merged = mergeBackendLamps(gatewayCatalog);

  assert.equal(merged.length, 16, "lampu 2BR harus hilang saat room adalah 1BR");
  assert.ok(!merged.some((lamp) => lamp.id > 15));
  assert.equal(mergeBackendLamps([]).length, 0, "katalog kosong harus menghapus data lama");
});

test("mergeBackendLamps tidak memakai nama atau nilai lokal saat data backend kosong", () => {
  const merged = mergeBackendLamps([{ id: 0 }]);
  assert.equal(merged[0].name, "");
  assert.equal(merged[0].alias, "");
  assert.equal(merged[0].value, 0);
});

