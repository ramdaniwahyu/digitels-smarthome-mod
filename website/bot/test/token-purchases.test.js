import assert from "node:assert/strict";
import test from "node:test";

import { formatTokenAmount, parseTokenPurchaseMessage } from "../src/token-purchases.js";

test("parses room names with numbers and shorthand rupiah amounts", () => {
  assert.deepEqual(
    parseTokenPurchaseMessage("#Kamar 203 20k isi token listrik AC"),
    {
      room_name: "Kamar 203",
      amount: 20_000,
      amount_raw: "20k",
      purpose: "isi token listrik AC",
    },
  );
});

test("parses million aliases, grouped numbers, and decimal shorthand", () => {
  assert.equal(parseTokenPurchaseMessage("#Lobby 1 jt perawatan")?.amount, 1_000_000);
  assert.equal(parseTokenPurchaseMessage("#Gudang 1 mil cadangan")?.amount, 1_000_000);
  assert.equal(parseTokenPurchaseMessage("#Ruang 1 1 million penggantian")?.amount, 1_000_000);
  assert.equal(parseTokenPurchaseMessage("#Kamar 204 25.000 topup")?.amount, 25_000);
  assert.equal(parseTokenPurchaseMessage("#Ruang 7 1,5 jt topup")?.amount, 1_500_000);
});

test("requires room, amount, and purpose and ignores non-hash messages", () => {
  assert.equal(parseTokenPurchaseMessage("Kamar 203 20k token"), null);
  assert.equal(parseTokenPurchaseMessage("#Kamar 203 tanpa nominal"), null);
  assert.match(parseTokenPurchaseMessage("#20k isi token")?.error || "", /Nama ruangan/);
  assert.match(parseTokenPurchaseMessage("#Kamar 203 20k")?.error || "", /Keperluan/);
});

test("formats normalized token values as rupiah", () => {
  assert.equal(formatTokenAmount(1_000_000), "Rp1.000.000");
});
