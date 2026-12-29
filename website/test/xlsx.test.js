import assert from "node:assert/strict";
import test from "node:test";

import { makeXlsxBlob } from "../src/features/xlsx.js";

function containsBytes(buffer, target) {
  for (let offset = 0; offset <= buffer.length - target.length; offset += 1) {
    if (target.every((byte, index) => buffer[offset + index] === byte)) return true;
  }
  return false;
}

test("XLSX report embeds documentation photos in a dedicated worksheet", async () => {
  const imageBytes = new Uint8Array([0xff, 0xd8, 0xff, 0x10, 0x20, 0x30]);
  const blob = makeXlsxBlob(
    [["Ticket ID"], ["tkt1220261"]],
    [20],
    {
      sheetName: "Laporan Ticket",
      documentationSheet: {
        name: "Dokumentasi Foto",
        rows: [["ID Ticket", "Foto"], ["tkt1220261", "Tertanam"]],
        widths: [20, 26],
        images: [{
          bytes: imageBytes,
          row: 2,
          column: 1,
          widthPx: 120,
          heightPx: 80,
          description: "tkt1220261 - Dokumentasi awal",
        }],
      },
    },
  );
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const workbook = new TextDecoder().decode(bytes);

  assert.equal(blob.type, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.match(workbook, /Laporan Ticket/);
  assert.match(workbook, /Dokumentasi Foto/);
  assert.match(workbook, /xl\/drawings\/drawing1\.xml/);
  assert.match(workbook, /xl\/media\/image1\.jpg/);
  assert.match(workbook, /Target="\.\.\/drawings\/drawing1\.xml"/);
  assert.match(workbook, /Target="\.\.\/media\/image1\.jpg"/);
  assert.match(workbook, /xdr:oneCellAnchor/);
  assert.match(workbook, /r:embed="rId1"/);
  assert.ok(containsBytes(bytes, imageBytes));
});

test("XLSX report without documentation photos remains a single worksheet", async () => {
  const blob = makeXlsxBlob([["No", "Nama"], ["1", "Room 1"]], [8, 20]);
  const workbook = new TextDecoder().decode(await blob.arrayBuffer());

  assert.match(workbook, /Pendataan KWH/);
  assert.match(workbook, /width="8" customWidth="1"/);
  assert.doesNotMatch(workbook, /xl\/drawings\/drawing1\.xml/);
  assert.doesNotMatch(workbook, /xl\/media\/image1\.jpg/);
});

test("XLSX token report embeds a receipt in the matching transaction row", async () => {
  const imageBytes = new Uint8Array([0xff, 0xd8, 0xff, 0x10]);
  const blob = makeXlsxBlob(
    [["Ruangan", "Foto bukti"], ["Kamar 203", ""]],
    [24, 24],
    { sheetName: "Pembelian Token", images: [{ bytes: imageBytes, row: 2, column: 1 }] },
  );
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const workbook = new TextDecoder().decode(bytes);
  assert.match(workbook, /<xdr:col>1<\/xdr:col>/);
  assert.match(workbook, /<xdr:row>1<\/xdr:row>/);
  assert.match(workbook, /<row r="2" ht="78" customHeight="1">/);
  assert.match(workbook, /Target="\.\.\/media\/image1\.jpg"/);
  assert.ok(containsBytes(bytes, imageBytes));
});
