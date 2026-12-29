import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ffmpegPath from "ffmpeg-static";

export const IMAGE_MAX_EDGE = 1600;
export const VIDEO_MAX_SHORT_EDGE = 720;
export const VIDEO_INPUT_MAX_BYTES = 64 * 1024 * 1024;
export const VIDEO_OUTPUT_MAX_BYTES = 25 * 1024 * 1024;
const IMAGE_SKIP_BYTES = 200 * 1024;
const FFMPEG_TIMEOUT_MS = 4 * 60 * 1000;

export const VIDEO_INPUT_TYPES = new Map([
  ["video/mp4", "mp4"],
  ["video/quicktime", "mov"],
  ["video/3gpp", "3gp"],
  ["video/webm", "webm"],
  ["video/x-matroska", "mkv"],
]);

const IMAGE_INPUT_EXTENSIONS = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);

// Transkode video berjalan satu per satu agar CPU server tidak jenuh.
let ffmpegQueue = Promise.resolve();

function runFfmpeg(args, { timeoutMs = FFMPEG_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      reject(new Error("FFmpeg tidak tersedia untuk platform ini."));
      return;
    }
    const ffmpegArgs = ["-hide_banner", "-loglevel", "error", "-nostdin", ...args];
    const command = process.platform === "win32" ? ffmpegPath : "nice";
    const commandArgs = process.platform === "win32" ? ffmpegArgs : ["-n", "10", ffmpegPath, ...ffmpegArgs];
    const child = spawn(command, commandArgs, {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-2000);
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg gagal (kode ${code}): ${stderr.trim()}`));
    });
  });
}

async function withTempFiles(inputExtension, data, outputName, work) {
  const dir = await mkdtemp(path.join(tmpdir(), "bot-media-"));
  try {
    const input = path.join(dir, `input.${inputExtension}`);
    const output = path.join(dir, outputName);
    await writeFile(input, data);
    await work(input, output);
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Perkecil foto (maks. 1600px, JPEG). Foto asli dipakai bila hasilnya tidak lebih kecil. */
export async function compressImage(data, mimeType, run = runFfmpeg) {
  const extension = IMAGE_INPUT_EXTENSIONS.get(mimeType);
  if (!extension || data.length <= IMAGE_SKIP_BYTES) return { data, mimeType };
  try {
    const output = await withTempFiles(extension, data, "output.jpg", (input, out) => run([
      "-y", "-i", input,
      "-vf", `scale='min(${IMAGE_MAX_EDGE},iw)':'min(${IMAGE_MAX_EDGE},ih)':force_original_aspect_ratio=decrease`,
      "-frames:v", "1", "-q:v", "5", out,
    ]));
    if (output.length > 0 && output.length < data.length) return { data: output, mimeType: "image/jpeg" };
  } catch {
    // Kompresi gagal: simpan foto asli (sudah divalidasi ukurannya).
  }
  return { data, mimeType };
}

/** Transkode video ke MP4 H.264 maks. 720p agar ringan di server. */
export function compressVideo(data, mimeType, run = runFfmpeg) {
  const extension = VIDEO_INPUT_TYPES.get(mimeType);
  if (!extension) return Promise.reject(new Error("Format video tidak didukung."));
  const job = ffmpegQueue.then(() => withTempFiles(extension, data, "output.mp4", (input, out) => run([
    "-y", "-i", input,
    "-vf", `scale='if(gt(iw,ih),-2,min(${VIDEO_MAX_SHORT_EDGE},iw))':'if(gt(iw,ih),min(${VIDEO_MAX_SHORT_EDGE},ih),-2)'`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "29", "-pix_fmt", "yuv420p", "-threads", "2",
    "-c:a", "aac", "-b:a", "64k", "-ac", "1",
    "-movflags", "+faststart", out,
  ])));
  ffmpegQueue = job.catch(() => {});
  return job.then((output) => ({ data: output, mimeType: "video/mp4" }));
}
