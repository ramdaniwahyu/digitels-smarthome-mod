/**
 * Mock Apps Script runtime untuk menguji logika eng.js di Node.
 * Jalankan: node .eng.spec.js
 *
 * ⚠️ LEGACY — alur WAHA + Google Apps Script sudah dinonaktifkan.
 * Test untuk implementasi aktif (whatsapp-web.js) ada di:
 *   website/bot/test/commands.test.js
 *   website/bot/test/server.test.js
 *
 * Model data: satu grid 2D per sheet (index 0 = baris spreadsheet 1).
 */
const fs = require("fs");
const vm = require("vm");

const sandbox = {
  console, require, process, Date, JSON, Math, Object, Array, String,
  Number, Boolean, RegExp, Error, parseInt, parseFloat, isNaN
};
vm.createContext(sandbox);

// ------------------------------------------------------------------
// Mock Spreadsheet
// ------------------------------------------------------------------
let sent = [];
let props = {};
let idCounter = 1;

function colToIndex(letters) {
  let col = 0;
  for (const ch of letters) col = col * 26 + (ch.charCodeAt(0) - 64);
  return col; // 1-based
}

function parseAddress(a1) {
  const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(a1.toUpperCase());
  if (!m) return null;
  const c1 = colToIndex(m[1]);
  const r1 = parseInt(m[2], 10);
  const c2 = m[3] ? colToIndex(m[3]) : c1;
  const r2 = m[4] ? parseInt(m[4], 10) : r1;
  return {
    row: r1, col: c1,
    numRows: r2 - r1 + 1,
    numCols: c2 - c1 + 1
  };
}

function makeSheet(name) {
  const self = {
    name,
    grid: [],       // grid[0] = baris 1
    _maxRow: 0,
    _maxCol: 0,

    getLastRow() {
      let last = 0;
      for (let i = 0; i < self.grid.length; i++) {
        const row = self.grid[i];
        if (!row) continue;
        if (row.some(v => v !== "" && v !== undefined && v !== null)) last = i + 1;
      }
      return last;
    },

    getLastColumn() {
      let last = 0;
      for (const row of self.grid) {
        if (!row) continue;
        for (let i = row.length - 1; i >= 0; i--) {
          const v = row[i];
          if (v !== "" && v !== undefined && v !== null) { last = i + 1; break; }
        }
      }
      return last;
    },

    _cell(r, c) {
      while (self.grid.length < r) self.grid.push([]);
      if (!self.grid[r - 1]) self.grid[r - 1] = [];
      while (self.grid[r - 1].length < c) self.grid[r - 1].push("");
      return self.grid[r - 1];
    },

    getRange(a, b, c, d) {
      let row, col, numRows, numCols;

      if (typeof a === "string") {
        const p = parseAddress(a);
        row = p.row; col = p.col; numRows = p.numRows; numCols = p.numCols;
      } else {
        row = a; col = b; numRows = c; numCols = d;
      }

      const range = {
        getValues() {
          const out = [];
          for (let i = 0; i < numRows; i++) {
            const vals = [];
            for (let j = 0; j < numCols; j++) {
              const r = self.grid[row - 1 + i];
              const v = r ? r[col - 1 + j] : "";
              vals.push(v === undefined ? "" : v);
            }
            out.push(vals);
          }
          return out;
        },
        getValue() {
          const r = self.grid[row - 1];
          const v = r ? r[col - 1] : "";
          return v === undefined ? "" : v;
        },
        setValues(v) {
          for (let i = 0; i < numRows; i++) {
            const line = self._cell(row + i, col + numCols - 1);
            for (let j = 0; j < numCols; j++) {
              line[col - 1 + j] = v[i][j];
            }
          }
          return range;
        },
        setValue(v) {
          const line = self._cell(row, col);
          line[col - 1] = v;
          return range;
        },
        setFontSize() { return range; },
        setFontWeight() { return range; },
        setBackground() { return range; },
        setNumberFormat() { return range; }
      };

      return range;
    },

    appendRow(row) {
      const r = self.getLastRow() + 1;
      const line = self._cell(r, row.length);
      for (let i = 0; i < row.length; i++) line[i] = row[i];
      return self;
    },

    setFrozenRows() { return self; },
    setColumnWidth() { return self; },
    clear() { self.grid = []; return self; }
  };

  return self;
}

const ss = {
  _sheets: {},
  getSheetByName(n) { return this._sheets[n] || null; },
  insertSheet(n) { const s = makeSheet(n); this._sheets[n] = s; return s; },
  setSpreadsheetTimeZone() {},
  getName() { return "Test SS"; },
  getUrl() { return "http://test"; }
};

// ------------------------------------------------------------------
// Mock services
// ------------------------------------------------------------------
sandbox.SpreadsheetApp = {
  openById: () => ss,
  flush: () => {}
};
sandbox.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: k => (k in props ? props[k] : null),
    setProperty: (k, v) => { props[k] = String(v); },
    getProperties: () => props,
    deleteProperty: k => { delete props[k]; }
  })
};
sandbox.LockService = {
  getScriptLock: () => ({ waitLock() {}, releaseLock() {} })
};
sandbox.Utilities = {
  formatDate: (d, tz, fmt) => {
    const p = n => String(n).padStart(2, "0");
    if (fmt === "yyyy") return String(d.getUTCFullYear());
    if (fmt === "H") return p(d.getUTCHours());
    if (fmt === "m") return p(d.getUTCMinutes());
    if (fmt === "Z") return "+00:00";
    if (fmt === "yyyy-MM-dd") {
      return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate());
    }
    if (fmt === "yyyy-MM") {
      return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1);
    }
    return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate()) +
      " " + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes()) + ":" + p(d.getUTCSeconds());
  },
  // WAHA asli: computeDigest(ALGORITHM, value) -> digest unik per pesan
  computeDigest: (algorithm, input) => {
    let h = 0;
    const str = String(input);
    for (let i = 0; i < str.length; i++) {
      h = (h * 31 + str.charCodeAt(i)) >>> 0;
    }
    return new Uint8Array([h & 255, (h >> 8) & 255, (h >> 16) & 255]);
  },
  base64EncodeWebSafe: (d) => "hash" + Array.from(d).join(""),
  getUuid: () => "uuid-" + idCounter++,
  DigestAlgorithm: { SHA_256: 1 }
};
sandbox.ContentService = {
  createTextOutput: t => ({
    _t: t,
    getContent() { return this._t; },
    setMimeType() { return this; }
  }),
  MimeType: { JSON: "application/json" }
};
sandbox.UrlFetchApp = {
  fetch: (url, opt) => {
    sent.push({ url, body: JSON.parse(opt.payload) });
    return { getResponseCode: () => 200, getContentText: () => "ok" };
  }
};
sandbox.Session = { getScriptTimeZone: () => "Asia/Makassar" };
sandbox.ScriptApp = {
  getProjectTriggers: () => [],
  deleteTrigger() {},
  newTrigger: () => ({
    timeBased: () => ({
      everyDays: () => ({ atHour: () => ({ create: () => ({}) }) })
    })
  })
};
sandbox.Logger = { log: () => {} };

// ------------------------------------------------------------------
// Load kode sumber
// ------------------------------------------------------------------
const src = fs.readFileSync("eng.js", "utf8");

vm.runInContext(
  src + "\n;globalThis.__api = {doPost, doGet, CONFIG, readTickets, summaryText," +
  " computeStats, nextTicketId, normalizeStatus, parsePriority, helpText, cleanupDuplicateKeys};",
  sandbox
);

const api = sandbox.__api;

// ------------------------------------------------------------------
// Helper test
// ------------------------------------------------------------------
let failures = 0;

function assert(name, cond, extra) {
  if (cond) {
    console.log("  PASS  " + name);
  } else {
    failures++;
    console.log("  FAIL  " + name + "  -> " + JSON.stringify(extra));
  }
}

function sheet(name) { return ss.getSheetByName(name); }

function parse(res) { return JSON.parse(res.getContent()); }

function post(body, id) {
  const res = api.doPost({
    parameter: { token: "T0KEN" },
    postData: {
      contents: JSON.stringify({
        event: "message",
        session: "engineering_bot",
        payload: {
          id: id || ("m" + idCounter++),
          from: "120363@g.us",
          fromMe: false,
          participant: "628999@c.us",
          pushName: "Andi",
          timestamp: Math.floor(Date.now() / 1000),
          body
        }
      })
    }
  });
  return JSON.parse(res.getContent());
}

// ------------------------------------------------------------------
// Setup
// ------------------------------------------------------------------
api.CONFIG.WAHA_BASE_URL = "https://waha.test";
api.CONFIG.WEBHOOK_TOKEN = "T0KEN";
props.SPREADSHEET_ID = "sheet1";
props.WEBHOOK_TOKEN = "T0KEN";
props.WAHA_BASE_URL = "https://waha.test";

const YEAR = new Date().getUTCFullYear();

console.log("\n=== TEST 1: complaint membuat ticket ===");
let r = post("#complaint AC kamar 203 tidak dingin");
assert("status success", r.status === "success", r);
let tickets = api.readTickets(sheet("TICKETS"));
assert("1 ticket dibuat", tickets.length === 1, tickets);
assert("ID format CMP-YYYY-0001", tickets[0]["Ticket ID"] === "CMP-" + YEAR + "-0001", tickets[0]["Ticket ID"]);
assert("tipe COMPLAIN", tickets[0]["Type"] === "COMPLAIN", tickets[0]);
assert("status BARU", tickets[0]["Status"] === "BARU", tickets[0]);
assert("prioritas NORMAL", tickets[0]["Priority"] === "NORMAL", tickets[0]);
assert("isi tersimpan", tickets[0]["Content"] === "AC kamar 203 tidak dingin", tickets[0]);
assert("pelapor = pushName", tickets[0]["Reporter"] === "Andi", tickets[0]);
assert("nomor terpisah", tickets[0]["Reporter Phone"] === "628999", tickets[0]);
assert("balasan terkirim", sent.length === 1 && sent[0].body.chatId === "120363@g.us", sent);
assert("isi balasan ada ID", sent[0].body.text.includes("CMP-" + YEAR + "-0001"), sent[0].body.text);
assert("mention pengirim", sent[0].body.text.startsWith("@628999"), sent[0].body.text);

console.log("\n=== TEST 2: prioritas [tinggi] ===");
post("#complaint [tinggi] Air panas tidak keluar");
tickets = api.readTickets(sheet("TICKETS"));
assert("prioritas TINGGI", tickets[1]["Priority"] === "TINGGI", tickets[1]);
assert("tag dibersihkan dari isi", tickets[1]["Content"] === "Air panas tidak keluar", tickets[1]["Content"]);

console.log("\n=== TEST 3: update status via #status ===");
r = post("#status CMP-" + YEAR + "-0001 DIBERJAKAN");
assert("status success", r.status === "success", r);
tickets = api.readTickets(sheet("TICKETS"));
assert("status jadi DIBERJAKAN", tickets[0]["Status"] === "DIBERJAKAN", tickets[0]);
assert("Updated At terisi", !!tickets[0]["Updated At"], tickets[0]);
assert("Updated By = pelapor", tickets[0]["Updated By"] === "Andi", tickets[0]);

console.log("\n=== TEST 4: transisi ilegal ditolak ===");
// DIBERJAKAN -> SELESAI itu legal. Yang ilegal: SELESAI -> DIBERJAKAN.
// Jadi tutup ticket #1 dulu, lalu coba ubah lagi.
sent = [];
post("#tutup CMP-" + YEAR + "-0001 Kompresor diganti");
tickets = api.readTickets(sheet("TICKETS"));
assert("ticket #1 jadi SELESAI", tickets[0]["Status"] === "SELESAI", tickets[0]);
sent = [];
post("#status CMP-" + YEAR + "-0001 DIBERJAKAN");
tickets = api.readTickets(sheet("TICKETS"));
assert("tidak jadi DIBERJAKAN", tickets[0]["Status"] === "SELESAI", tickets[0]);
assert("balasan penolakan", sent.length === 1 && /tidak bisa diubah/.test(sent[0].body.text), sent[0] && sent[0].body.text);

console.log("\n=== TEST 5: tutup ticket ===");
sent = [];
post("#tutup CMP-" + YEAR + "-0002 Filter diganti");
tickets = api.readTickets(sheet("TICKETS"));
const t2 = tickets.find(t => t["Ticket ID"] === "CMP-" + YEAR + "-0002");
assert("status SELESAI", t2["Status"] === "SELESAI", t2);
assert("Closed At terisi", !!t2["Closed At"], t2);
assert("resolusi tersimpan", t2["Resolution"] === "Filter diganti", t2);

console.log("\n=== TEST 6: assign PIC ===");
post("#pic CMP-" + YEAR + "-0001 Budi Santoso");
tickets = api.readTickets(sheet("TICKETS"));
assert("PIC tersimpan", tickets[0]["PIC"] === "Budi Santoso", tickets[0]);

console.log("\n=== TEST 7: alias perintah Indonesia ===");
post("#komplain Pintu kamar 302 tidak bisa dibuka");
tickets = api.readTickets(sheet("TICKETS"));
const last = tickets[tickets.length - 1];
assert("#komplain -> COMPLAIN", last["Type"] === "COMPLAIN", last);
assert("#komplain tetap prefix CMP", last["Ticket ID"].startsWith("CMP-"), last["Ticket ID"]);
post("#perbaikan Ganti filter AC lobby");
tickets = api.readTickets(sheet("TICKETS"));
assert("#perbaikan -> MAINTENANCE", tickets[tickets.length - 1]["Type"] === "MAINTENANCE", tickets[tickets.length - 1]);
assert("prefix MNT", tickets[tickets.length - 1]["Ticket ID"].startsWith("MNT-"), tickets[tickets.length - 1]["Ticket ID"]);

console.log("\n=== TEST 8: #list dan #ringkasan ===");
sent = [];
post("#list");
assert("#list terkirim", sent.length === 1 && sent[0].body.text.includes("Ticket terbaru"), sent[0] && sent[0].body.text);
sent = [];
post("#list SELESAI");
assert("#list filter status", sent.length === 1 && sent[0].body.text.includes("CMP-"), sent[0] && sent[0].body.text);
sent = [];
post("#ringkasan");
assert("#ringkasan ada total", sent.length === 1 && /Total ticket : \d/.test(sent[0].body.text), sent[0] && sent[0].body.text);
assert("#ringkasan ada hitungan tipe", /Komplain\s+: \d/.test(sent[0].body.text), sent[0].body.text);
sent = [];
post("#bantuan");
assert("#bantuan tampil", sent.length === 1 && sent[0].body.text.includes("Bot Engineering"), sent[0] && sent[0].body.text);

console.log("\n=== TEST 9: duplikat pesan diabaikan ===");
const before = api.readTickets(sheet("TICKETS")).length;
const d1 = post("#complaint duplikat test", "DUPMESSAGE");
const after1 = api.readTickets(sheet("TICKETS")).length;
const d2 = post("#complaint duplikat test", "DUPMESSAGE");
const after2 = api.readTickets(sheet("TICKETS")).length;
assert("pesan pertama masuk", after1 === before + 1, [before, after1]);
assert("pesan kedua diabaikan", d2.status === "duplicate" && after2 === after1, [d2, after2]);

console.log("\n=== TEST 10: validasi ===");
r = parse(api.doPost({ parameter: { token: "SALAH" }, postData: { contents: "{}" } }));
assert("token salah -> unauthorized", r.status === "unauthorized", r);
r = post("halo tanpa hashtag");
assert("tanpa hashtag -> no_command", r.status === "no_command", r);
r = post("#tidakdikenal abc");
assert("command asing -> unknown_command", r.status === "unknown_command", r);
r = parse(api.doPost({ parameter: {}, postData: { contents: "{}" } }));
assert("token kosong -> unauthorized", r.status === "unauthorized", r);

console.log("\n=== TEST 11: WAHA_LOG terisi ===");
const log = sheet("WAHA_LOG") || sheet("WAHA_LOG ");
assert("log sheet ada", !!log, Object.keys(ss._sheets));
assert("header log 12 kolom", log.getRange(1, 1, 1, 12).getValues()[0].length === 12, log.getRange(1, 1, 1, 12).getValues());
const logRows = log.grid.slice(1).filter(x => x && x.some(v => v !== ""));
assert("banyak baris log", logRows.length >= 12, logRows.length);
const complaintRow = logRows.find(x => x[3] === "#complaint");
assert("baris complaint: isi + ticket id", complaintRow && complaintRow[4] && complaintRow[9], complaintRow);
const statusRow = logRows.find(x => x[3] === "#status");
assert("baris status: isi + status", statusRow && statusRow[9] && statusRow[10], statusRow);
const picRow = logRows.find(x => x[3] === "#pic");
assert("baris pic: nama PIC", picRow && picRow[11] === "Budi Santoso", picRow);

console.log("\n=== TEST 12: DASHBOARD ===");
const dash = sheet("DASHBOARD");
assert("dashboard ada", !!dash, Object.keys(ss._sheets));
const flat = JSON.stringify(dash.grid);
assert("dashboard ada judul", flat.includes("ENGINEERING DASHBOARD"), flat.slice(0, 120));
assert("dashboard ada ringkasan status", flat.includes("Ringkasan per Status"), flat.slice(0, 200));
assert("dashboard ada TOTAL", flat.includes("TOTAL"), flat.slice(0, 300));
assert("dashboard ada tabel terbaru", flat.includes("10 Ticket Terbaru"), flat.slice(0, 400));

console.log("\n=== TEST 13: statistik ===");
tickets = api.readTickets(sheet("TICKETS"));
const stats = api.computeStats(tickets);
assert("total = jumlah ticket", stats.total === tickets.length, stats);
assert("byStatus hitung", stats.byStatus.SELESAI === 2, stats.byStatus);
assert("byType hitung", stats.byType.COMPLAIN === 4, stats.byType);
assert("open dihitung", stats.open === tickets.length - stats.byStatus.SELESAI - stats.byStatus.DIBATALKAN, stats);
assert("semua ticket hari ini", stats.todayCreated === tickets.length, stats);

console.log("\n=== TEST 14: ID unik & berurutan ===");
const ids = api.readTickets(sheet("TICKETS")).map(t => t["Ticket ID"]);
assert("semua ID unik", new Set(ids).size === ids.length, ids);
const cmpIds = ids.filter(i => i.startsWith("CMP-")).sort();
assert("nomor CMP berurutan", cmpIds[0].endsWith("0001") && cmpIds[1].endsWith("0002"), cmpIds);

console.log("\n=== TEST 15: normalisasi status ===");
assert("'selesai' -> SELESAI", api.normalizeStatus("selesai") === "SELESAI", api.normalizeStatus("selesai"));
assert("'done' -> SELESAI", api.normalizeStatus("done") === "SELESAI", api.normalizeStatus("done"));
assert("'batal' -> DIBATALKAN", api.normalizeStatus("batal") === "DIBATALKAN", api.normalizeStatus("batal"));
assert("'ngantuk' -> ''", api.normalizeStatus("ngantuk") === "", api.normalizeStatus("ngantuk"));

console.log("\n=== TEST 16: health check ===");
const health = JSON.parse(api.doGet().getContent());
assert("status online", health.status === "online", health);
assert("configured terdeteksi", health.configured.webhookToken === true, health);

console.log("\n=== TEST 17: cleanup property duplikat ===");
props["WAHA_OLDL"] = String(Date.now() - 40 * 24 * 3600 * 1000);
props["WAHA_NEW"] = String(Date.now());
const removed = api.cleanupDuplicateKeys();
assert("property lama dihapus", removed === 1 && !("WAHA_OLDL" in props), removed);
assert("property baru tetap", "WAHA_NEW" in props, Object.keys(props));

console.log(failures ? "\n>>> " + failures + " TEST GAGAL" : "\n>>> SEMUA TEST LULUS");
process.exitCode = failures ? 1 : 0;
