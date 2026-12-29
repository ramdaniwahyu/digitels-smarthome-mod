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

test("accepts only exact database room names followed immediately by an amount", () => {
  const rooms = ["D107", "Kamar 203", "1509", "D107 A"];
  assert.deepEqual(parseTokenPurchaseMessage("#d107 20000 isi token 50k", rooms), {
    room_name: "D107", amount: 20_000, amount_raw: "20000", purpose: "isi token 50k",
  });
  assert.equal(parseTokenPurchaseMessage("#1509 20k listrik", rooms)?.room_name, "1509");
  assert.equal(parseTokenPurchaseMessage("#D107 A 20k listrik", rooms)?.room_name, "D107 A");
  assert.equal(parseTokenPurchaseMessage("#D107X 20k listrik", rooms), null);
  assert.equal(parseTokenPurchaseMessage("# D107 20k listrik", rooms), null);
  assert.equal(parseTokenPurchaseMessage("#D107 salah 20k listrik", rooms), null);
  assert.equal(parseTokenPurchaseMessage("#bebas 20k listrik", rooms), null);
  assert.match(parseTokenPurchaseMessage("#D107 20k", rooms)?.error || "", /Keperluan/);
});

test("accepts a room short name and stores its canonical full name", () => {
  const rooms = [
    { name: "G218", room_name: "G218" },
    { name: "BG18", room_name: "G218" },
    { name: "BG18 A", room_name: "G218 A" },
  ];
  assert.equal(parseTokenPurchaseMessage("#bg18 50k topup", rooms)?.room_name, "G218");
  assert.equal(parseTokenPurchaseMessage("#G218 50k topup", rooms)?.room_name, "G218");
  assert.equal(parseTokenPurchaseMessage("#BG18 A 50k topup", rooms)?.room_name, "G218 A");
  assert.equal(parseTokenPurchaseMessage("#BG18X 50k topup", rooms), null);
  assert.equal(parseTokenPurchaseMessage("#BG18 topup 50k", rooms), null);
  assert.match(parseTokenPurchaseMessage("#BG18 50k", rooms)?.error || "", /Keperluan/);
});

test("rejects ambiguous short names instead of choosing a room by order", () => {
  const rooms = [
    { name: "BG18", room_name: "G218" },
    { name: "bg18", room_name: "G219" },
  ];
  assert.match(parseTokenPurchaseMessage("#BG18 50k topup", rooms)?.error || "", /beberapa room/);
  assert.match(parseTokenPurchaseMessage("#BG18 50k topup", rooms.reverse())?.error || "", /beberapa room/);
});
