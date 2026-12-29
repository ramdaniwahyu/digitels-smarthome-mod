import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import test from "node:test";
import ffmpegPath from "ffmpeg-static";
import { compressImage, compressVideo } from "../src/media.js";

test("compressImage memakai hasil kompresi bila lebih kecil", async () => {
  const original = Buffer.alloc(500 * 1024, 1);
  const result = await compressImage(original, "image/png", async (args) => {
    await writeFile(args.at(-1), Buffer.alloc(1000, 2));
  });
  assert.equal(result.mimeType, "image/jpeg");
  assert.equal(result.data.length, 1000);
});

test("compressImage mempertahankan foto asli bila ffmpeg gagal atau foto kecil", async () => {
  const big = Buffer.alloc(500 * 1024, 1);
  const failed = await compressImage(big, "image/jpeg", async () => { throw new Error("x"); });
  assert.equal(failed.data, big);
  const small = Buffer.alloc(1000, 1);
  const skipped = await compressImage(small, "image/jpeg", async () => { throw new Error("tidak boleh dipanggil"); });
  assert.equal(skipped.data, small);
});

test("compressVideo menghasilkan video/mp4 dan menolak format asing", async () => {
  const result = await compressVideo(Buffer.from("video"), "video/quicktime", async (args) => {
    assert.equal(args[args.indexOf("-c:v") + 1], "libx264");
    await writeFile(args.at(-1), Buffer.from("mp4"));
  });

  test("video MOV benar-benar dikompresi menjadi MP4 yang dapat dibaca", async () => {
    const mov = execFileSync(ffmpegPath, [
      "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=64x64:r=10",
      "-t", "0.3", "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mov", "pipe:1",
    ]);
    const output = await compressVideo(mov, "video/quicktime");
    assert.equal(output.mimeType, "video/mp4");
    assert.equal(output.data.toString("ascii", 4, 8), "ftyp");
    execFileSync(ffmpegPath, ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "null", "-"], { input: output.data });
  });
  assert.equal(result.mimeType, "video/mp4");
  assert.equal(result.data.toString(), "mp4");
  await assert.rejects(() => compressVideo(Buffer.from("x"), "video/avi"));
});
