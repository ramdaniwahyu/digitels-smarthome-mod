// Smoke test halaman website: buka di Chrome headless, tangkap error JS.
//
// Cara pakai:
//   1) jalankan dev server:  npm run dev:frontend   (atau npm run dev)
//   2) jalankan cek:         npm run check:page
//
// Output "ERROR: (tidak ada error)" + appChildren > 0 = halaman ter-render.

import { createRequire } from "node:module";
import fs from "node:fs";

const require = createRequire(import.meta.url);

function loadPuppeteer() {
  try {
    return require("puppeteer");
  } catch {
    // puppeteer ikut ter-install di workspace bot
    return require("../bot/node_modules/puppeteer");
  }
}

function findChrome() {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  return candidates.find((path) => fs.existsSync(path)) || undefined;
}

const url = process.argv[2] || "http://127.0.0.1:5173/";
const puppeteer = loadPuppeteer();
const executablePath = findChrome();

const browser = await puppeteer.launch({
  ...(executablePath ? { executablePath } : {}),
  headless: "new",
  args: ["--disable-dev-shm-usage"],
});
const page = await browser.newPage();

const errors = [];
const logs = [];
page.on("console", (msg) => {
  logs.push(`[${msg.type()}] ${msg.text()}`);
  if (msg.type() === "error") errors.push(msg.text());
});
page.on("pageerror", (err) => errors.push(`PAGEERROR: ${err.message}`));

await page.goto(url, { waitUntil: "networkidle2", timeout: 45000 }).catch((e) => errors.push(`GOTO: ${e.message}`));
await new Promise((r) => setTimeout(r, 2000));

const info = await page.evaluate(() => ({
  appChildren: document.querySelector("#app")?.children.length ?? -1,
  textLength: (document.body?.innerText ?? "").length,
  preview: (document.body?.innerText ?? "").slice(0, 160).replace(/\s+/g, " "),
}));

await browser.close();

console.log("=== ERROR JS ===");
console.log(errors.length ? errors.join("\n") : "(tidak ada error)");
console.log("=== INFO HALAMAN ===");
console.log(JSON.stringify(info, null, 2));

const jsErrors = errors.filter((e) => e.startsWith("PAGEERROR") || e.startsWith("GOTO"));
if (jsErrors.length || info.appChildren === 0) {
  console.log("\nHASIL: GAGAL - halaman tidak ter-render");
  process.exit(1);
}
console.log("\nHASIL: OK - halaman ter-render");
