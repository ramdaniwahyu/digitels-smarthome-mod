import test from "node:test";
import assert from "node:assert/strict";

import { materialInput, nextMaterialId } from "../backend/features/materials.js";

test("nextMaterialId melanjutkan nomor tertinggi", () => {
  assert.equal(nextMaterialId([]), "M001");
  assert.equal(nextMaterialId([{ item_id: "M003" }, { item_id: "M010" }, { item_id: "x" }]), "M011");
});

test("materialInput menghitung sisa stok dan menolak angka tidak valid", () => {
  assert.deepEqual(materialInput({ name: " Amplas ", stock_in: "50", used: "20", stock: "" }), {
    name: "Amplas", stock_in: 50, used: 20, stock: 30,
  });
  assert.equal(materialInput({ name: "Amplas", stock_in: "10", used: "2", stock: "9" }).stock, 9);
  assert.throws(() => materialInput({ name: "", stock_in: "1" }), /Nama/);
  assert.throws(() => materialInput({ name: "A", stock_in: "-1" }), /angka/);
});
