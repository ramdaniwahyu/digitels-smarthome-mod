import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { PDFDocument } from "pdf-lib";
import { createTokenPurchasesPdf } from "../src/features/tokenPdf.js";

test("PDF gabungan memuat setiap transaksi dan foto, dan gagal jika bukti tidak tersedia", async () => {
  const jpeg = await sharp({ create: { width: 4, height: 4, channels: 3, background: "white" } }).jpeg().toBuffer();
  const oldDocument = globalThis.document;
  const oldBitmap = globalThis.createImageBitmap;
  const text = [];
  let photos = 0;
  globalThis.document = {
    createElement() {
      return {
        getContext() {
          return {
            fillRect() {},
            fillText(value) { text.push(value); },
            measureText(value) { return { width: value.length * 15 }; },
            drawImage() { photos += 1; },
          };
        },
        toBlob(callback) { callback(new Blob([jpeg], { type: "image/jpeg" })); },
      };
    },
  };
  globalThis.createImageBitmap = async () => ({ width: 100, height: 100, close() {} });
  try {
    const purchases = [
      { room_name: "D107", amount: 20000, purpose: "Listrik", photo_url: "/foto", id: "1" },
      { room_name: "A207", amount: 30000, purpose: "Cadangan", id: "2" },
    ];
    const bytes = await createTokenPurchasesPdf(purchases, async () => new Blob([jpeg]));
    assert.equal((await PDFDocument.load(bytes)).getPageCount(), 2);
    assert.ok(text.includes("Ruangan: D107"));
    assert.ok(text.includes("Ruangan: A207"));
    assert.equal(photos, 1);
    await assert.rejects(createTokenPurchasesPdf(purchases, async () => { throw new Error("foto gagal"); }), /foto gagal/);
  } finally {
    globalThis.document = oldDocument;
    globalThis.createImageBitmap = oldBitmap;
  }
});
