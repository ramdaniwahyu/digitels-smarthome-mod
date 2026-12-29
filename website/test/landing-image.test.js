import assert from "node:assert/strict";
import test from "node:test";
import { landingImageDataUrl } from "../src/features/landingImage.js";

test("gambar kecil dipertahankan dan file bukan gambar ditolak", async (t) => {
  const original = globalThis.FileReader;
  t.after(() => { globalThis.FileReader = original; });
  globalThis.FileReader = class {
    readAsDataURL(file) {
      this.result = `data:${file.type};base64,original`;
      this.onload();
    }
  };
  assert.equal(await landingImageDataUrl({ type: "image/png", size: 100 }, 1000, 600), "data:image/png;base64,original");
  await assert.rejects(landingImageDataUrl({ name: "test.txt", type: "text/plain", size: 1 }, 1000, 600), /bukan gambar/);
});

test("gambar besar dikompres ulang sampai memenuhi batas dan URL dibersihkan", async (t) => {
  const originals = { FileReader: globalThis.FileReader, Image: globalThis.Image, document: globalThis.document };
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  t.after(() => {
    Object.assign(globalThis, originals);
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });
  let revoked = false;
  let attempts = 0;
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => { revoked = true; };
  globalThis.Image = class {
    naturalWidth = 2400;
    naturalHeight = 1200;
    set src(value) { this.onload(); }
  };
  globalThis.FileReader = class {
    readAsDataURL(file) { this.result = `data:${file.type};base64,compressed`; this.onload(); }
  };
  globalThis.document = {
    createElement() {
      return {
        getContext: () => ({ fillRect() {}, drawImage() {} }),
        toBlob(callback) {
          attempts += 1;
          callback({ type: "image/jpeg", size: attempts === 1 ? 200 : 80 });
        },
      };
    },
  };
  assert.equal(await landingImageDataUrl({ name: "large.png", type: "image/png", size: 2000 }, 100, 600), "data:image/jpeg;base64,compressed");
  assert.equal(attempts, 2);
  assert.equal(revoked, true);
});

test("gambar rusak menghasilkan error dan URL dibersihkan", async (t) => {
  const originalImage = globalThis.Image;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  t.after(() => {
    globalThis.Image = originalImage;
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });
  let revoked = false;
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => { revoked = true; };
  globalThis.Image = class { set src(value) { this.onerror(); } };
  await assert.rejects(landingImageDataUrl({ name: "rusak.jpg", type: "image/jpeg", size: 2000 }, 100, 600), /tidak dapat dibaca/);
  assert.equal(revoked, true);
});
