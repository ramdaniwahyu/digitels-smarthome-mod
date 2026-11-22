/************************************************************
 * WAHA - GOOGLE SHEETS ENGINEERING BOT  (v2)
 *
 * Jembatan WhatsApp (WAHA WebJS)  <->  Google Spreadsheet
 *
 * Spreadsheet : AC Cleaning
 * Worksheet   : WAHA_LOG   (audit semua pesan)
 *               TICKETS    (rekap pekerjaan / komplain)
 *               DASHBOARD  (ringkasan otomatis)
 *
 * PERINTAH :
 *   #complaint <isi>      -> buat ticket komplain
 *   #maintenance <isi>    -> buat ticket pekerjaan
 *   #report <isi>         -> buat laporan / catatan
 *   #status <ID> [status] -> lihat / ubah status ticket
 *   #pic <ID> <nama>      -> tentukan PIC
 *   #tutup <ID> [catatan] -> tutup ticket (SELESAI)
 *   #batal <ID> [alasan]  -> batalkan ticket
 *   #list [status]        -> daftar ticket terbaru
 *   #ringkasan            -> rekap manual
 *   #bantuan              -> daftar perintah
 *
 * Prefix "[tinggi]" di awal isi = prioritas TINGGI.
 *
 * SETUP (WAHA - Google Apps Script):
 *   1. Isi Script Properties (Project Settings > Script Properties):
 *        SPREADSHEET_ID  = id spreadsheet
 *        WEBHOOK_TOKEN   = token acak untuk URL webhook WAHA
 *        WAHA_BASE_URL   = https://waha.example.com   (tanpa /api/sendText)
 *        WAHA_API_KEY    = API key WAHA (kosongkan bila tanpa key)
 *        REPORT_GROUP_ID = chatId grup engineering (opsional)
 *      Jalankan setupProperties() untuk mengisi otomatis dari CONFIG.
 *   2. Jalankan initializeSpreadsheet() sekali.
 *   3. Jalankan setupTriggers() untuk ringkasan harian otomatis.
 *   4. Deploy : Deploy > New deployment > Web app > Execute as Me.
 *   5. Di WAHA : webhook -> URL web app + ?token=<WEBHOOK_TOKEN>,
 *      event = message, payload = all.
 ************************************************************/


/************************************************************
 * 1. CONFIGURATION
 *
 * Nilai rahasia TIDAK disimpan di file ini.
 * Semua diambil dari Script Properties, fallback ke nilai di bawah.
 ************************************************************/

const CONFIG = {

  // --- Spreadsheet ---
  SPREADSHEET_ID:
    "1qhcQ5MB1xNWZaa4h0cTE_MjSN-VBotzRvf1JeTW-6hQ",

  SHEETS: {
    LOG: "WAHA_LOG",
    TICKETS: "TICKETS",
    DASHBOARD: "DASHBOARD"
  },

  // Nama alternatif bila sheet lama pakai spasi (mis. "WAHA_LOG ")
  SHEET_ALIASES: {
    LOG: ["WAHA_LOG ", "WAHA_LOG"],
    TICKETS: ["TICKETS", "TICKET "],
    DASHBOARD: ["DASHBOARD", "RINGKASAN"]
  },

  TIMEZONE: "Asia/Makassar",

  // --- WAHA (self-hosted) ---
  WAHA_BASE_URL: "",

  WAHA_SEND_PATH: "/api/sendText",

  // Header auth WAHA Server. Kosongkan bila WAHA tanpa API key.
  WAHA_AUTH_HEADER: "X-Api-Key",
  WAHA_API_KEY: "",

  // --- Webhook ---
  WEBHOOK_TOKEN: "",

  // Grup engineering (chatId berakhiran @g.us) untuk ringkasan harian.
  // Kosongkan = pakai grup terakhir yang mengirim perintah.
  REPORT_GROUP_ID: "",

  // Balas memakai mention '@<nomor>' di depan pesan.
  MENTION_SENDER: true,

  // Jam ringkasan harian (menurut Asia/Makassar).
  DAILY_SUMMARY_HOUR: 18,
  DAILY_SUMMARY_MINUTE: 0,

  // Umur data duplikasi yang disimpan (hari).
  DEDUPE_RETENTION_DAYS: 30,

  // Jarak minimal antar rebuild sheet DASHBOARD (menit).
  DASHBOARD_REBUILD_INTERVAL_MINIT: 2,

  // --- Sheet: WAHA_LOG ---
  // Kolom 1-8 = format lama (tetap), kolom 9+ = tambahan baru.
  HEADERS: [
    "Timestamp",
    "Sender",
    "Group",
    "Command",
    "Complaint",
    "Maintenance",
    "Report",
    "Message ID",
    "Detail",
    "Ticket ID",
    "Status",
    "PIC"
  ],

  // --- Sheet: TICKETS ---
  TICKET_HEADERS: [
    "Ticket ID",
    "Type",
    "Status",
    "Priority",
    "Content",
    "Reporter",
    "Reporter Phone",
    "Group",
    "PIC",
    "Created At",
    "Updated At",
    "Resolution",
    "Closed At",
    "Updated By"
  ],

  // --- Sheet: DASHBOARD ---
  // DASHBOARD dibangun ulang oleh rebuildDashboard(), jadi tidak ada
  // header tetap yang perlu dipastikan di sini.

  // --- Perintah ---
  COMMANDS: {
    complaint:   { alias: ["complaint", "komplain", "keluhan"], type: "COMPLAIN" },
    maintenance: { alias: ["maintenance", "perbaikan", "servis"],    type: "MAINTENANCE" },
    report:      { alias: ["report", "laporan"],                    type: "REPORT" },
    status:      { alias: ["status"],                              type: null },
    pic:         { alias: ["pic"],                                 type: null },
    tutup:       { alias: ["tutup", "selesai", "done"],             type: null },
    batal:       { alias: ["batal", "cancel"],                     type: null },
    list:        { alias: ["list", "daftar"],                      type: null },
    ringkasan:   { alias: ["ringkasan", "summary", "rekap"],        type: null },
    bantuan:     { alias: ["bantuan", "help", "menu"],              type: null }
  },

  TICKET_PREFIX: {
    COMPLAIN: "CMP",
    MAINTENANCE: "MNT",
    REPORT: "RPT"
  },

  STATUSES: ["BARU", "DIBERJAKAN", "MENUNGGU", "SELESAI", "DIBATALKAN"],

  // Status yang boleh diubah dari status saat ini.
  ALLOWED_TRANSITIONS: {
    "BARU":        ["DIBERJAKAN", "MENUNGGU", "SELESAI", "DIBATALKAN"],
    "DIBERJAKAN": ["MENUNGGU", "SELESAI", "DIBATALKAN"],
    "MENUNGGU":   ["DIBERJAKAN", "SELESAI", "DIBATALKAN"],
    "SELESAI":    [],
    "DIBATALKAN": ["BARU"]
  },

  PRIORITIES: ["RENDAH", "NORMAL", "TINGGI"],

  MAX_CONTENT_LENGTH: 1000
};


/************************************************************
 * 2. UTILITIES
 ************************************************************/

/** Ambil Script Property sebagai override, fallback ke CONFIG. */
function prop(key, fallback) {
  const value = PropertiesService
    .getScriptProperties()
    .getProperty(key);
  return value !== null && value !== "" ? value : fallback;
}

/** Config aktif (Script Properties > CONFIG). */
function cfg(key) {
  const map = {
    SPREADSHEET_ID: "SPREADSHEET_ID",
    WAHA_BASE_URL: "WAHA_BASE_URL",
    WAHA_API_KEY: "WAHA_API_KEY",
    WAHA_AUTH_HEADER: "WAHA_AUTH_HEADER",
    WEBHOOK_TOKEN: "WEBHOOK_TOKEN",
    REPORT_GROUP_ID: "REPORT_GROUP_ID"
  };
  const propKey = map[key] || key;
  return prop(propKey, CONFIG[key] || "");
}

/** Format tanggal waktu lokal (timezone config). */
function nowLocal() {
  return Utilities.formatDate(
    new Date(),
    CONFIG.TIMEZONE,
    "yyyy-MM-dd HH:mm:ss"
  );
}

function todayKey() {
  return Utilities.formatDate(
    new Date(),
    CONFIG.TIMEZONE,
    "yyyy-MM-dd"
  );
}

/** Bersihkan teks: rapikan spasi, potong panjang. */
function cleanText(text, maxLength) {
  let out = String(text == null ? "" : text)
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();

  const max = maxLength || CONFIG.MAX_CONTENT_LENGTH;

  if (out.length > max) {
    out = out.substring(0, max - 3) + "...";
  }

  return out;
}

/** Ambil nomor telepon saja (tanpa @c.us / @g.us). */
function phoneOf(value) {
  return String(value || "").replace(/[^0-9]/g, "");
}

/** Potongan teks untuk tampilan ringkas. */
function shortText(text, length) {
  const clean = cleanText(text, 100000).replace(/\n/g, " ");
  const max = length || 60;
  return clean.length > max
    ? clean.substring(0, max - 3) + "..."
    : clean;
}

/** Tanggal di sheet bisa Date (kalau diformat) atau string. */
function toDateString(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(
      value,
      CONFIG.TIMEZONE,
      "yyyy-MM-dd HH:mm:ss"
    );
  }
  return String(value || "");
}

/** Normalisasi status dari input user. */
function normalizeStatus(text) {
  const raw = String(text || "").trim().toUpperCase().replace(/\s+/g, "_");
  const alias = {
    BARU: "BARU",
    NEW: "BARU",
    DIBERJAKAN: "DIBERJAKAN",
    KERJA: "DIBERJAKAN",
    PROGRESS: "DIBERJAKAN",
    MENUNGGU: "MENUNGGU",
    WAITING: "MENUNGGU",
    SELESAI: "SELESAI",
    DONE: "SELESAI",
    CLOSED: "SELESAI",
    DIBATALKAN: "DIBATALKAN",
    BATAL: "DIBATALKAN",
    CANCEL: "DIBATALKAN"
  };
  return alias[raw] || "";
}


/************************************************************
 * 3. WHATSAPP SENDER (WAHA)
 ************************************************************/

/** Kirim pesan teks ke chat (grup atau pribadi). */
function sendWhatsApp(chatId, text) {

  const base = String(cfg("WAHA_BASE_URL") || "").replace(/\/+$/, "");

  if (!base) {
    console.error("WAHA_BASE_URL kosong - tidak bisa mengirim balasan");
    return false;
  }

  const url = base + CONFIG.WAHA_SEND_PATH;

  const headers = { "Content-Type": "application/json" };

  const apiKey = cfg("WAHA_API_KEY");

  if (apiKey && CONFIG.WAHA_AUTH_HEADER) {
    headers[CONFIG.WAHA_AUTH_HEADER] = apiKey;
  }

  const payload = { chatId: chatId, text: text };

  for (let attempt = 1; attempt <= 2; attempt++) {

    try {

      const res = UrlFetchApp.fetch(url, {
        method: "post",
        contentType: "application/json",
        headers: headers,
        payload: JSON.stringify(payload),
        muteHttpExceptions: true
      });

      const code = res.getResponseCode();

      if (code >= 200 && code < 300) {
        return true;
      }

      console.error("WAHA error " + code + ": " + res.getContentText());

    } catch (err) {
      console.error("WAHA exception: " + err.message);
    }

  }

  return false;
}

/** Balas ke chat + mention pengirim. */
function reply(chatId, senderPhone, text) {

  let body = text;

  if (CONFIG.MENTION_SENDER && senderPhone) {
    body = "@" + senderPhone + "\n" + text;
  }

  return sendWhatsApp(chatId, body);
}


/************************************************************
 * 4. SHEET HELPERS
 ************************************************************/

/** Cari sheet berdasarkan daftar nama alternatif, buat bila tidak ada. */
function getOrCreateSheet(ss, type) {

  const names = CONFIG.SHEET_ALIASES[type] || [CONFIG.SHEETS[type]];

  for (const name of names) {
    const sheet = ss.getSheetByName(name);
    if (sheet) return sheet;
  }

  return ss.insertSheet(CONFIG.SHEETS[type]);
}

/** Pastikan sheet punya seluruh kolom yang dibutuhkan (data lama tidak dirusak). */
function ensureColumns(sheet, headers) {

  if (!sheet.getLastRow()) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    return;
  }

  const width = Math.max(sheet.getLastColumn(), headers.length);

  const row1 = sheet.getRange(1, 1, 1, width).getValues()[0];
  const existing = row1.map(function (v) { return String(v || "").trim(); });

  let nextCol = 1;

  existing.forEach(function (v, i) {
    if (v) nextCol = i + 2;
  });

  headers.forEach(function (h) {
    if (existing.indexOf(h) === -1) {
      sheet.getRange(1, nextCol).setValue(h);
      nextCol++;
    }
  });

}

/** Buka spreadsheet + sheet yang dibutuhkan. */
function openWorkbook() {

  const ss = SpreadsheetApp.openById(cfg("SPREADSHEET_ID"));

  const logSheet = getOrCreateSheet(ss, "LOG");
  const ticketSheet = getOrCreateSheet(ss, "TICKETS");
  const dashSheet = getOrCreateSheet(ss, "DASHBOARD");

  ensureColumns(logSheet, CONFIG.HEADERS);
  ensureColumns(ticketSheet, CONFIG.TICKET_HEADERS);

  return {
    ss: ss,
    log: logSheet,
    tickets: ticketSheet,
    dashboard: dashSheet
  };
}

/** Ambil semua ticket sebagai array object. */
function readTickets(ticketSheet) {

  const lastRow = ticketSheet.getLastRow();

  if (lastRow < 2) return [];

  const values = ticketSheet
    .getRange(2, 1, lastRow - 1, CONFIG.TICKET_HEADERS.length)
    .getValues();

  return values.map(function (row, i) {
    const obj = { __row: i + 2 };
    CONFIG.TICKET_HEADERS.forEach(function (h, c) {
      obj[h] = row[c];
    });
    return obj;
  });

}

/** Cari ticket berdasarkan ID (case-insensitive). */
function findTicket(tickets, id) {

  const key = String(id || "").trim().toUpperCase();

  if (!key) return null;

  for (const t of tickets) {
    if (String(t["Ticket ID"] || "").toUpperCase() === key) {
      return t;
    }
  }

  return null;
}

/** Tulis field ticket (1 baris) + Updated At. */
function updateTicketRow(ticketSheet, rowNumber, values) {

  const width = CONFIG.TICKET_HEADERS.length;
  const current = ticketSheet.getRange(rowNumber, 1, 1, width).getValues()[0];

  values.forEach(function (pair) {
    current[pair.index] = pair.value;
  });

  current[CONFIG.TICKET_HEADERS.indexOf("Updated At")] = nowLocal();

  ticketSheet.getRange(rowNumber, 1, 1, width).setValues([current]);

}

/** Bangun id berikutnya: CMP-2026-0001 */
function nextTicketId(ticketSheet, type) {

  const prefix = CONFIG.TICKET_PREFIX[type] || "TKT";
  const year = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, "yyyy");
  const head = prefix + "-" + year + "-";

  const lastRow = ticketSheet.getLastRow();
  let max = 0;

  if (lastRow > 1) {

    const ids = ticketSheet.getRange(2, 1, lastRow - 1, 1).getValues();

    for (const row of ids) {

      const id = String(row[0] || "");

      if (id.indexOf(head) === 0) {
        const number = parseInt(id.substring(head.length).replace(/\D/g, ""), 10);
        if (!isNaN(number) && number > max) max = number;
      }

    }

  }

  return head + String(max + 1).padStart(4, "0");
}


/************************************************************
 * 5. RINGKASAN & DASHBOARD
 ************************************************************/

/** Hitung statistik ticket. */
function computeStats(tickets) {

  const stats = {
    total: tickets.length,
    byStatus: {},
    byType: {},
    byMonth: {},
    byPic: {},
    todayCreated: 0,
    todayClosed: 0,
    open: 0
  };

  CONFIG.STATUSES.forEach(function (s) { stats.byStatus[s] = 0; });
  stats.byType.COMPLAIN = 0;
  stats.byType.MAINTENANCE = 0;
  stats.byType.REPORT = 0;

  const today = todayKey();

  tickets.forEach(function (t) {

    const status = String(t["Status"] || "BARU").toUpperCase();
    const type = String(t["Type"] || "").toUpperCase();
    const pic = String(t["PIC"] || "").trim() || "Unassigned";
    const created = toDateString(t["Created At"]).substring(0, 10);
    const closed = toDateString(t["Closed At"]).substring(0, 10);

    stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;
    stats.byType[type] = (stats.byType[type] || 0) + 1;
    stats.byPic[pic] = (stats.byPic[pic] || 0) + 1;

    const month = created.substring(0, 7);
    if (month) stats.byMonth[month] = (stats.byMonth[month] || 0) + 1;

    if (created === today) stats.todayCreated++;
    if (closed === today) stats.todayClosed++;

    if (status !== "SELESAI" && status !== "DIBATALKAN") stats.open++;

  });

  return stats;
}

/** Teks ringkasan (dipakai juga untuk pesan harian). */
function summaryText(tickets, title) {

  const stats = computeStats(tickets);

  const lines = [];

  lines.push("*" + (title || "Ringkasan Engineering") + "*");
  lines.push("Tanggal: " + todayKey());
  lines.push("");
  lines.push("Total ticket : " + stats.total);
  lines.push("Baru         : " + (stats.byStatus.BARU || 0));
  lines.push("Dikerjakan   : " + (stats.byStatus.DIBERJAKAN || 0));
  lines.push("Menunggu     : " + (stats.byStatus.MENUNGGU || 0));
  lines.push("Selesai      : " + (stats.byStatus.SELESAI || 0));
  lines.push("Dibatalkan   : " + (stats.byStatus.DIBATALKAN || 0));
  lines.push("Open         : " + stats.open);
  lines.push("");
  lines.push("Komplain     : " + (stats.byType.COMPLAIN || 0));
  lines.push("Maintenance  : " + (stats.byType.MAINTENANCE || 0));
  lines.push("Laporan      : " + (stats.byType.REPORT || 0));

  const today = todayKey();

  const todayTickets = tickets.filter(function (t) {
    return toDateString(t["Created At"]).substring(0, 10) === today;
  });

  if (todayTickets.length) {

    lines.push("");
    lines.push("*Ticket hari ini (" + todayTickets.length + ")*");

    todayTickets.slice(-8).forEach(function (t) {
      lines.push(
        "-" + t["Ticket ID"] + " [" + t["Status"] + "] " +
        shortText(t["Content"], 45)
      );
    });

  }

  return lines.join("\n");
}

/**
 * Tulis ulang sheet DASHBOARD.
 *
 * Rebuild cukup berat (baca semua ticket + tulis ulang sheet), dan dipanggil
 * pada setiap perubahan ticket. Karena webhook WAHA punya timeout, rebuild
 * di-throttle: minimal DASHBOARD_REBUILD_INTERVAL_MENIT menit antar rebuild.
 * Paksa dengan force = true (mis. saat ringkasan harian).
 */
function rebuildDashboard(dashSheet, tickets, force) {

  const props = PropertiesService.getScriptProperties();
  const stampKey = "DASHBOARD_LAST_REBUILD";

  if (!force) {

    const last = Number(props.getProperty(stampKey) || 0);
    const elapsed = Date.now() - last;
    const minGap = (CONFIG.DASHBOARD_REBUILD_INTERVAL_MINIT || 2) * 60000;

    if (last && elapsed < minGap) {
      return false;
    }

  }

  const stats = computeStats(tickets);

  dashSheet.clear();

  // Judul
  dashSheet.getRange("A1").setValue("ENGINEERING DASHBOARD");
  dashSheet.getRange("A1").setFontSize(14).setFontWeight("bold");
  dashSheet.getRange("A2").setValue("Terakhir diperbarui: " + nowLocal());

  // Tabel status
  dashSheet.getRange("A4").setValue("Ringkasan per Status");
  dashSheet.getRange("A4").setFontWeight("bold");

  const statusRows = CONFIG.STATUSES.map(function (s) {
    return [s, stats.byStatus[s] || 0];
  });

  statusRows.push(["TOTAL", stats.total]);

  dashSheet.getRange("A5:B5").setValues([["Status", "Jumlah"]]);
  dashSheet.getRange("A5:B5").setFontWeight("bold").setBackground("#e8f0fe");
  dashSheet.getRange(6, 1, statusRows.length, 2).setValues(statusRows);

  // Tabel tipe
  const typeStart = 6 + statusRows.length + 2;

  dashSheet.getRange(typeStart, 1).setValue("Ringkasan per Tipe");
  dashSheet.getRange(typeStart, 1).setFontWeight("bold");

  dashSheet.getRange(typeStart + 1, 1, 1, 2).setValues([["Tipe", "Jumlah"]]);
  dashSheet.getRange(typeStart + 1, 1, 1, 2)
    .setFontWeight("bold").setBackground("#e8f0fe");

  const typeRows = [
    ["COMPLAIN", stats.byType.COMPLAIN || 0],
    ["MAINTENANCE", stats.byType.MAINTENANCE || 0],
    ["REPORT", stats.byType.REPORT || 0]
  ];

  dashSheet.getRange(typeStart + 2, 1, 3, 2).setValues(typeRows);

  // Per bulan
  const monthStart = typeStart + 6;

  dashSheet.getRange(monthStart, 1).setValue("Ticket per Bulan");
  dashSheet.getRange(monthStart, 1).setFontWeight("bold");

  dashSheet.getRange(monthStart + 1, 1, 1, 2).setValues([["Bulan", "Jumlah"]]);
  dashSheet.getRange(monthStart + 1, 1, 1, 2)
    .setFontWeight("bold").setBackground("#e8f0fe");

  const months = Object.keys(stats.byMonth).sort().reverse().slice(0, 12);

  if (months.length) {
    const monthRows = months.map(function (m) { return [m, stats.byMonth[m]]; });
    dashSheet.getRange(monthStart + 2, 1, monthRows.length, 2).setValues(monthRows);
  }

  // PIC teraktif
  const picStart = monthStart + 2 + months.length + 1;

  dashSheet.getRange(picStart, 1).setValue("Beban per PIC");
  dashSheet.getRange(picStart, 1).setFontWeight("bold");

  dashSheet.getRange(picStart + 1, 1, 1, 2).setValues([["PIC", "Jumlah"]]);
  dashSheet.getRange(picStart + 1, 1, 1, 2)
    .setFontWeight("bold").setBackground("#e8f0fe");

  const pics = Object.keys(stats.byPic)
    .sort(function (a, b) { return stats.byPic[b] - stats.byPic[a]; })
    .slice(0, 12);

  if (pics.length) {
    const picRows = pics.map(function (p) { return [p, stats.byPic[p]]; });
    dashSheet.getRange(picStart + 2, 1, picRows.length, 2).setValues(picRows);
  }

  // Ticket terbaru
  const recentStart = picStart + 2 + pics.length + 1;

  dashSheet.getRange(recentStart, 1).setValue("10 Ticket Terbaru");
  dashSheet.getRange(recentStart, 1).setFontWeight("bold");

  const recentHead = ["Ticket ID", "Tipe", "Status", "PIC", "Dibuat", "Isi"];

  dashSheet.getRange(recentStart + 1, 1, 1, recentHead.length).setValues([recentHead]);
  dashSheet.getRange(recentStart + 1, 1, 1, recentHead.length)
    .setFontWeight("bold").setBackground("#e8f0fe");

  const recent = tickets.slice(-10).reverse().map(function (t) {
    return [
      t["Ticket ID"],
      t["Type"],
      t["Status"],
      t["PIC"] || "",
      toDateString(t["Created At"]),
      shortText(t["Content"], 50)
    ];
  });

  if (recent.length) {
    dashSheet.getRange(recentStart + 2, 1, recent.length, recentHead.length).setValues(recent);
  }

  dashSheet.setColumnWidth(1, 150);
  dashSheet.setColumnWidth(6, 260);

  SpreadsheetApp.flush();

  props.setProperty(stampKey, String(Date.now()));

  return true;
}


/************************************************************
 * 6. COMMAND HANDLERS
 ************************************************************/

function helpText() {

  const lines = [];

  lines.push("*🤖 Bot Engineering - bantuan perintah*");
  lines.push("");
  lines.push("#complaint <isi>      - catat komplain tamu");
  lines.push("#maintenance <isi>    - catat pekerjaan/perbaikan");
  lines.push("#report <isi>         - catat laporan/catatan");
  lines.push("#status <ID> [status] - lihat atau ubah status ticket");
  lines.push("#pic <ID> <nama>      - tentukan PIC");
  lines.push("#tutup <ID> [catatan] - tutup ticket (SELESAI)");
  lines.push("#batal <ID> [alasan]  - batalkan ticket");
  lines.push("#list [status]        - daftar ticket terbaru");
  lines.push("#ringkasan            - rekap pekerjaan");
  lines.push("#bantuan              - tampilkan pesan ini");
  lines.push("");
  lines.push("Status: BARU, DIBERJAKAN, MENUNGGU, SELESAI, DIBATALKAN");
  lines.push("Contoh: #complaint [tinggi] AC kamar 203 tidak dingin");

  return lines.join("\n");
}

/** Parse prefix prioritas "[tinggi]". */
function parsePriority(content) {

  const match = String(content).match(
    /^\s*\[(tinggi|urgent|tingkat|low|rendah)\]\s*/i
  );

  if (!match) {
    return { priority: "NORMAL", content: cleanText(content) };
  }

  const tag = match[1].toLowerCase();

  const priority = (tag === "tinggi" || tag === "urgent" || tag === "tingkat")
    ? "TINGGI"
    : "RENDAH";

  return {
    priority: priority,
    content: cleanText(content.replace(match[0], ""))
  };
}

/** Buat ticket baru. */
function createTicket(ctx, type, rawContent) {

  const parsed = parsePriority(rawContent);

  if (!parsed.content) {
    return reply(ctx.chatId, ctx.phone,
      "Isi ticket tidak boleh kosong.\n" +
      "Contoh: #complaint AC kamar 203 tidak dingin");
  }

  const wb = ctx.workbook;
  const ticketSheet = wb.tickets;

  const ticketId = nextTicketId(ticketSheet, type);

  const row = [
    ticketId,
    type,
    "BARU",
    parsed.priority,
    parsed.content,
    ctx.sender,
    ctx.phone,
    ctx.groupId,
    "",
    nowLocal(),
    nowLocal(),
    "",
    "",
    ctx.sender
  ];

  ticketSheet.appendRow(row);

  const tickets = readTickets(ticketSheet);
  rebuildDashboard(wb.dashboard, tickets);

  const lines = [];

  lines.push("✅ *Ticket " + type + " tercatat*");
  lines.push("ID       : " + ticketId);
  lines.push("Isi      : " + parsed.content);
  lines.push("Status   : BARU");
  lines.push("Prioritas: " + parsed.priority);
  lines.push("Pelapor  : " + ctx.sender);
  lines.push("Waktu    : " + nowLocal());
  lines.push("");
  lines.push("Lacak dengan: #status " + ticketId);

  reply(ctx.chatId, ctx.phone, lines.join("\n"));

  return { ticketId: ticketId, status: "BARU", pic: "" };
}

/** Lihat detail satu ticket. */
function showTicket(ctx, ticketId) {

  const wb = ctx.workbook;
  const tickets = readTickets(wb.tickets);

  const t = findTicket(tickets, ticketId);

  if (!t) {
    return reply(ctx.chatId, ctx.phone,
      "❌ Ticket " + ticketId + " tidak ditemukan.\n" +
      "Gunakan #list untuk melihat daftar ticket.");
  }

  const lines = [];

  lines.push("*🎫 " + t["Ticket ID"] + "*");
  lines.push("Tipe      : " + t["Type"]);
  lines.push("Status    : " + t["Status"]);
  lines.push("Prioritas : " + t["Priority"]);
  lines.push("Isi       : " + t["Content"]);
  lines.push("Pelapor   : " + t["Reporter"]);
  lines.push("PIC       : " + (t["PIC"] || "-"));
  lines.push("Dibuat    : " + toDateString(t["Created At"]));
  lines.push("Diupdate  : " + toDateString(t["Updated At"]));

  if (t["Resolution"]) {
    lines.push("Resolusi  : " + t["Resolution"]);
  }

  reply(ctx.chatId, ctx.phone, lines.join("\n"));

  return { status: current, pic: String(t["PIC"] || "") };
}

/** Ubah status ticket. */
function changeStatus(ctx, ticketId, newStatus, note) {

  const wb = ctx.workbook;
  const tickets = readTickets(wb.tickets);

  const t = findTicket(tickets, ticketId);

  if (!t) {
    return reply(ctx.chatId, ctx.phone,
      "❌ Ticket " + ticketId + " tidak ditemukan.");
  }

  const current = String(t["Status"] || "BARU").toUpperCase();

  if (current === newStatus) {
    return reply(ctx.chatId, ctx.phone,
      "ℹ️ Ticket " + t["Ticket ID"] + " sudah berstatus " + current + ".");
  }

  const allowed = CONFIG.ALLOWED_TRANSITIONS[current] || [];

  if (allowed.indexOf(newStatus) === -1) {
    return reply(ctx.chatId, ctx.phone,
      "❌ Status " + current + " tidak bisa diubah ke " + newStatus + ".\n" +
      "Pilihan: " + (allowed.length ? allowed.join(", ") : "(tidak ada)"));
  }

  const idx = CONFIG.TICKET_HEADERS.indexOf("Status");
  const values = [{ index: idx, value: newStatus }];

  if (newStatus === "SELESAI" || newStatus === "DIBATALKAN") {
    values.push({
      index: CONFIG.TICKET_HEADERS.indexOf("Closed At"),
      value: nowLocal()
    });
    values.push({
      index: CONFIG.TICKET_HEADERS.indexOf("Resolution"),
      value: note || (newStatus === "SELESAI" ? "Selesai" : "Dibatalkan")
    });
  } else if (note) {
    const prev = String(t["Resolution"] || "");
    values.push({
      index: CONFIG.TICKET_HEADERS.indexOf("Resolution"),
      value: prev ? prev + " | " + note : note
    });
  }

  values.push({
    index: CONFIG.TICKET_HEADERS.indexOf("Updated By"),
    value: ctx.sender
  });

  updateTicketRow(wb.tickets, t.__row, values);

  rebuildDashboard(wb.dashboard, readTickets(wb.tickets));

  const lines = [];

  lines.push("🔄 *Status " + t["Ticket ID"] + " diperbarui*");
  lines.push(current + " → " + newStatus);
  lines.push("Isi : " + shortText(t["Content"], 80));

  if (note) lines.push("Catatan: " + note);

  reply(ctx.chatId, ctx.phone, lines.join("\n"));

  return { status: newStatus, pic: String(t["PIC"] || "") };
}

/** Tentukan PIC. */
function assignPic(ctx, ticketId, picName) {

  const wb = ctx.workbook;
  const tickets = readTickets(wb.tickets);

  const t = findTicket(tickets, ticketId);

  if (!t) {
    return reply(ctx.chatId, ctx.phone,
      "❌ Ticket " + ticketId + " tidak ditemukan.");
  }

  const clean = cleanText(picName, 80);

  if (!clean) {
    return reply(ctx.chatId, ctx.phone,
      "Format: #pic <ID> <nama PIC>");
  }

  updateTicketRow(wb.tickets, t.__row, [
    { index: CONFIG.TICKET_HEADERS.indexOf("PIC"), value: clean },
    { index: CONFIG.TICKET_HEADERS.indexOf("Updated By"), value: ctx.sender }
  ]);

  rebuildDashboard(wb.dashboard, readTickets(wb.tickets));

  reply(ctx.chatId, ctx.phone,
    "👤 PIC " + t["Ticket ID"] + " → " + clean);

  return clean;
}

/** Daftar ticket. */
function listTickets(ctx, statusFilter) {

  const wb = ctx.workbook;
  const tickets = readTickets(wb.tickets);

  let filtered = tickets;

  if (statusFilter) {
    filtered = tickets.filter(function (t) {
      return String(t["Status"] || "").toUpperCase() === statusFilter;
    });
  }

  if (!filtered.length) {
    return reply(ctx.chatId, ctx.phone,
      "Tidak ada ticket" + (statusFilter ? " berstatus " + statusFilter : "") + ".");
  }

  const recent = filtered.slice(-10).reverse();

  const lines = [];

  lines.push("*📋 Ticket terbaru (" + recent.length + "/" + filtered.length + ")*");

  recent.forEach(function (t) {
    lines.push(
      t["Ticket ID"] + " [" + t["Status"] + "] " +
      shortText(t["Content"], 45) +
      (t["PIC"] ? " @ " + t["PIC"] : "")
    );
  });

  reply(ctx.chatId, ctx.phone, lines.join("\n"));
}


/************************************************************
 * 7. MAIN WEBHOOK RECEIVER
 ************************************************************/

function doPost(e) {

  const lock = LockService.getScriptLock();

  try {

    // ------------------------------------------------------
    // A. VALIDASI REQUEST
    // ------------------------------------------------------

    if (!e || !e.parameter) {
      return jsonResponse({ status: "invalid_request" });
    }

    const expectedToken = cfg("WEBHOOK_TOKEN");

    if (!expectedToken) {
      return jsonResponse({
        status: "config_error",
        message: "WEBHOOK_TOKEN belum diisi di Script Properties"
      });
    }

    const receivedToken = e.parameter.token || "";

    if (receivedToken !== expectedToken) {
      return jsonResponse({ status: "unauthorized" });
    }

    if (!e.postData || !e.postData.contents) {
      return jsonResponse({ status: "empty_request" });
    }

    // ------------------------------------------------------
    // B. PARSE PAYLOAD WAHA
    // ------------------------------------------------------

    const data = JSON.parse(e.postData.contents);

    if (data.event !== "message") {
      return jsonResponse({ status: "ignored_event" });
    }

    const msg = data.payload || {};

    // ------------------------------------------------------
    // C. FILTER GRUP + BOT SENDIRI
    // ------------------------------------------------------

    const groupId = msg.from || "";

    if (!groupId.endsWith("@g.us")) {
      return jsonResponse({ status: "not_group" });
    }

    if (msg.fromMe === true) {
      return jsonResponse({ status: "from_me" });
    }

    // ------------------------------------------------------
    // D. ISI PESAN
    // ------------------------------------------------------

    const message = (msg.body || "").trim();

    if (!message) {
      return jsonResponse({ status: "empty_message" });
    }

    // ------------------------------------------------------
    // E. LOCK
    // ------------------------------------------------------

    lock.waitLock(20000);

    try {

      const properties = PropertiesService.getScriptProperties();

      // ----------------------------------------------------
      // F. PROTEKSI DUPLIKAT
      // ----------------------------------------------------

      const messageId = String(msg.id || "");

      let messageKey = "";

      if (messageId) {

        const digest = Utilities.computeDigest(
          Utilities.DigestAlgorithm.SHA_256,
          messageId
        );

        messageKey = "WAHA_" + Utilities.base64EncodeWebSafe(digest);

        if (properties.getProperty(messageKey)) {
          return jsonResponse({
            status: "duplicate",
            messageId: messageId
          });
        }

      }

      // ----------------------------------------------------
      // G. SPREADSHEET
      // ----------------------------------------------------

      const wb = openWorkbook();

      // ----------------------------------------------------
      // H. KONTEKS
      // ----------------------------------------------------

      // Nama pengirim.
      // WAHA Core tidak mengirim 'pushName' pada payload pesan masuk
      // (field itu hanya ada di /me). Untuk pesan grup, nama pengirim
      // ada di 'author'. Fallback ke participant (nomor) sebagai
      // efforts terakhir.
      const sender = msg.author || msg.pushName || msg.participant || "Unknown";

      // Nomor telepon pengirim (untuk mention).
      const phone = phoneOf(msg.participant || msg.author);

      const ctx = {
        workbook: wb,
        chatId: groupId,
        groupId: groupId,
        sender: sender,
        phone: phone,
        messageId: messageId
      };

      // ----------------------------------------------------
      // I. PARSE PERINTAH
      // ----------------------------------------------------

      const match = message.match(/^#([a-zA-Z0-9_-]+)\s*([\s\S]*)$/);

      if (!match) {
        return jsonResponse({ status: "no_command" });
      }

      const rawCommand = match[1].toLowerCase();
      const content = cleanText(match[2] || "");

      // Cocokkan alias
      let command = "";
      let commandDef = null;

      for (const key in CONFIG.COMMANDS) {

        const def = CONFIG.COMMANDS[key];

        if (def.alias.indexOf(rawCommand) !== -1) {
          command = key;
          commandDef = def;
          break;
        }

      }

      if (!commandDef) {
        return jsonResponse({
          status: "unknown_command",
          command: rawCommand
        });
      }

      // ----------------------------------------------------
      // J. DISPATCH
      // ----------------------------------------------------

      const result = dispatch(ctx, command, commandDef, content);

      // ----------------------------------------------------
      // K. CATAT LOG (+ info ticket bila ada)
      // ----------------------------------------------------

      appendLog(wb.log, ctx, command, content, result);

      // ----------------------------------------------------
      // L. SIMPAN PENANDA DUPLIKAT
      // ----------------------------------------------------

      if (messageKey) {
        properties.setProperty(messageKey, String(Date.now()));
      }

      return jsonResponse({
        status: "success",
        command: command,
        result: result
      });

    } finally {
      lock.releaseLock();
    }

  } catch (error) {

    console.error(error);

    return jsonResponse({
      status: "error",
      message: error.message
    });

  }

}

/** Tulis audit ke WAHA_LOG. */
function appendLog(logSheet, ctx, command, content, result) {

  const info = result || {};

  const row = [
    nowLocal(),
    ctx.sender,
    ctx.groupId,
    "#" + command,
    command === "complaint" ? content : "",
    command === "maintenance" ? content : "",
    command === "report" ? content : "",
    ctx.messageId,
    content,
    info.ticketId || "",
    info.status || "",
    info.pic || ""
  ];

  logSheet.appendRow(row);

  return row;
}

/** Terjemahkan perintah ke aksi. */
function dispatch(ctx, command, def, content) {

  switch (command) {

    case "complaint":
    case "maintenance":
    case "report":
      return createTicket(ctx, def.type, content);

    case "status": {
      const parts = content.split(/\s+/);
      const ticketId = parts.shift() || "";
      const statusArg = normalizeStatus(parts.join(" "));

      if (!ticketId) {
        reply(ctx.chatId, ctx.phone,
          "Format: #status <ID> [status baru]\n" +
          "Contoh: #status CMP-2026-0001 DIBERJAKAN");
        return { ok: false };
      }

      if (statusArg) {
        const res = changeStatus(ctx, ticketId, statusArg, "");
        return {
          ok: true,
          ticketId: ticketId,
          status: (res && res.status) || statusArg,
          pic: (res && res.pic) || ""
        };
      }

      const res = showTicket(ctx, ticketId);
      return {
        ok: true,
        ticketId: ticketId,
        status: (res && res.status) || "",
        pic: (res && res.pic) || ""
      };
    }

    case "pic": {
      const parts = content.split(/\s+/);
      const ticketId = parts.shift() || "";
      const picName = parts.join(" ");

      if (!ticketId || !picName) {
        reply(ctx.chatId, ctx.phone,
          "Format: #pic <ID> <nama PIC>\n" +
          "Contoh: #pic CMP-2026-0001 Budi Santoso");
        return { ok: false };
      }

      assignPic(ctx, ticketId, picName);
      return { ok: true, ticketId: ticketId, pic: picName };
    }

    case "tutup": {
      const parts = content.split(/\s+/);
      const ticketId = parts.shift() || "";
      const note = parts.join(" ");

      if (!ticketId) {
        reply(ctx.chatId, ctx.phone,
          "Format: #tutup <ID> [catatan]\n" +
          "Contoh: #tutup CMP-2026-0001 AC sudah diganti");
        return { ok: false };
      }

      changeStatus(ctx, ticketId, "SELESAI", note);
      return { ok: true, ticketId: ticketId, status: "SELESAI", pic: "" };
    }

    case "batal": {
      const parts = content.split(/\s+/);
      const ticketId = parts.shift() || "";
      const note = parts.join(" ");

      if (!ticketId) {
        reply(ctx.chatId, ctx.phone,
          "Format: #batal <ID> [alasan]\n" +
          "Contoh: #batal CMP-2026-0001 tamu pindah kamar");
        return { ok: false };
      }

      changeStatus(ctx, ticketId, "DIBATALKAN", note);
      return { ok: true, ticketId: ticketId, status: "DIBATALKAN", pic: "" };
    }

    case "list": {
      const statusArg = normalizeStatus(content);
      listTickets(ctx, statusArg);
      return { ok: true };
    }

    case "ringkasan": {
      const tickets = readTickets(ctx.workbook.tickets);
      reply(ctx.chatId, ctx.phone, summaryText(tickets));
      return { ok: true };
    }

    case "bantuan":
      reply(ctx.chatId, ctx.phone, helpText());
      return { ok: true };

    default:
      reply(ctx.chatId, ctx.phone, helpText());
      return { ok: false };

  }

}


/************************************************************
 * 8. HEALTH CHECK
 ************************************************************/

function doGet() {

  return jsonResponse({
    service: "WAHA Engineering Bot",
    status: "online",
    timezone: CONFIG.TIMEZONE,
    sheets: CONFIG.SHEETS,
    commands: Object.keys(CONFIG.COMMANDS),
    configured: {
      spreadsheet: Boolean(cfg("SPREADSHEET_ID")),
      webhookToken: Boolean(cfg("WEBHOOK_TOKEN")),
      wahaUrl: Boolean(cfg("WAHA_BASE_URL"))
    }
  });

}

/** Response JSON. */
function jsonResponse(data) {

  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);

}


/************************************************************
 * 9. RINGKASAN HARIAN OTOMATIS (TRIGGER)
 ************************************************************/

/** Dipanggil trigger harian. Kirim ringkasan ke grup engineering. */
function sendDailySummary() {

  const wb = openWorkbook();

  const tickets = readTickets(wb.tickets);

  rebuildDashboard(wb.dashboard, tickets, true);

  const groupId = cfg("REPORT_GROUP_ID") || lastKnownGroup(wb.tickets);

  if (!groupId) {
    console.error("Tidak ada REPORT_GROUP_ID dan grup belum pernah dipakai");
    return "NO_GROUP";
  }

  const text = summaryText(tickets, "📊 Ringkasan Harian Engineering");

  const ok = sendWhatsApp(groupId, text);

  return ok ? "SENT" : "FAILED";

}

/** Ambil grup terakhir yang mengirim perintah (dari TICKETS). */
function lastKnownGroup(ticketSheet) {

  const lastRow = ticketSheet.getLastRow();

  if (lastRow < 2) return "";

  for (let r = lastRow; r >= 2; r--) {
    const group = ticketSheet.getRange(r, 8, 1, 1).getValues()[0][0];
    if (group) return String(group);
  }

  return "";
}

/** Buat trigger harian. Jalankan sekali dari editor Apps Script. */
function setupTriggers() {

  const triggers = ScriptApp.getProjectTriggers();

  triggers.forEach(function (t) {
    if (t.getHandlerFunction() === "sendDailySummary") {
      ScriptApp.deleteTrigger(t);
    }
  });

  // Trigger memakai jam script. Kita hitung jam script yang setara
  // dengan DAILY_SUMMARY_HOUR di Asia/Makassar (UTC+8, tanpa DST).
  //
  // 1. Ambil "hari ini 00:00 UTC"
  // 2. Geser ke 18:00 Asia/Makassar  = 10:00 UTC
  // 3. Format instant itu dalam timezone script -> jam & menit script
  const utcMidnight = new Date();
  const utcMidnightUtc = Date.UTC(
    utcMidnight.getUTCFullYear(),
    utcMidnight.getUTCMonth(),
    utcMidnight.getUTCDate(),
    0, 0, 0, 0
  );

  const targetUtc = utcMidnightUtc +
    (CONFIG.DAILY_SUMMARY_HOUR - 8) * 3600000 +
    CONFIG.DAILY_SUMMARY_MINUTE * 60000;

  const scriptTz = Session.getScriptTimeZone();

  const targetLocal = Utilities.formatDate(
    new Date(targetUtc),
    scriptTz,
    "H"
  );

  const targetMinuteRaw = Utilities.formatDate(
    new Date(targetUtc),
    scriptTz,
    "m"
  );

  const hour = parseInt(targetLocal, 10);

  // Catatan: trigger harian Apps Script selalu menyala di menit :00.
  // Bila menit target >= 30, geser ke jam berikutnya agar tetap "paling dekat".
  const targetMinute = parseInt(targetMinuteRaw, 10);
  const minute = 0;
  let triggerHour = hour;

  if (targetMinute >= 30) {
    triggerHour = (hour + 1) % 24;
  }

  ScriptApp.newTrigger("sendDailySummary")
    .timeBased()
    .everyDays(1)
    .atHour(triggerHour)
    .create();

  Logger.log(
    "Trigger harian dibuat. Script TZ: " + scriptTz +
    " | target " + CONFIG.DAILY_SUMMARY_HOUR + ":" +
    ("0" + CONFIG.DAILY_SUMMARY_MINUTE).slice(-2) + " Asia/Makassar" +
    " = " + triggerHour + ":00 waktu script"
  );

  return "TRIGGER_CREATED";

}


/************************************************************
 * 10. SETUP & UTILITAS
 ************************************************************/

/**
 * Simpan konfigurasi ke Script Properties.
 * Jalankan sekali setelah mengisi nilai di CONFIG.
 */
function setupProperties() {

  const properties = PropertiesService.getScriptProperties();

  const keys = [
    "SPREADSHEET_ID",
    "WEBHOOK_TOKEN",
    "WAHA_BASE_URL",
    "WAHA_API_KEY",
    "WAHA_AUTH_HEADER",
    "REPORT_GROUP_ID"
  ];

  keys.forEach(function (key) {

    const value = CONFIG[key];

    if (value) {
      properties.setProperty(key, String(value));
      Logger.log("Disimpan: " + key);
    }

  });

  return "PROPERTIES_SET";

}

/**
 * Buat sheet + header. Jalankan sekali.
 * Sheet WAHA_LOG lama tetap dipakai, kolom baru ditambahkan otomatis.
 */
function initializeSpreadsheet() {

  const wb = openWorkbook();

  wb.ss.setSpreadsheetTimeZone(CONFIG.TIMEZONE);

  // Format kolom agar rapi
  wb.tickets.setColumnWidth(1, 120);
  wb.tickets.setColumnWidth(5, 320);
  wb.tickets.setColumnWidth(8, 180);
  wb.tickets.setColumnWidth(12, 260);

  wb.log.setColumnWidth(5, 220);
  wb.log.setColumnWidth(6, 220);
  wb.log.setColumnWidth(7, 220);
  wb.log.setColumnWidth(9, 220);

  // Refresh dashboard
  rebuildDashboard(wb.dashboard, readTickets(wb.tickets), true);

  SpreadsheetApp.flush();

  Logger.log("Spreadsheet: " + wb.ss.getName());
  Logger.log("Spreadsheet URL: " + wb.ss.getUrl());
  Logger.log("Log sheet     : " + wb.log.getName());
  Logger.log("Ticket sheet  : " + wb.tickets.getName());
  Logger.log("Dashboard     : " + wb.dashboard.getName());

  return "SUCCESS";

}

/** Test webhook dengan payload simulasi. */
function testWebhook() {

  const mockEvent = {
    parameter: { token: cfg("WEBHOOK_TOKEN") },
    postData: {
      contents: JSON.stringify({
        event: "message",
        session: "engineering_bot",
        payload: {
          id: "TEST-" + Utilities.getUuid(),
          from: "120363123456789@g.us",
          fromMe: false,
          participant: "628123456789@c.us",
          pushName: "Test User",
          timestamp: Math.floor(Date.now() / 1000),
          body: "#complaint [tinggi] AC kamar 203 tidak dingin"
        }
      })
    }
  };

  const result = doPost(mockEvent);

  Logger.log("TEST RESULT: " + result.getContent());

  return result.getContent();

}

/** Diagnostic spreadsheet + konfigurasi. */
function diagnoseSpreadsheet() {

  const wb = openWorkbook();

  Logger.log("Spreadsheet    : " + wb.ss.getName());
  Logger.log("Spreadsheet URL: " + wb.ss.getUrl());
  Logger.log("Log sheet      : " + wb.log.getName() +
    " (rows: " + wb.log.getLastRow() + ")");
  Logger.log("Ticket sheet   : " + wb.tickets.getName() +
    " (rows: " + wb.tickets.getLastRow() + ")");
  Logger.log("Dashboard      : " + wb.dashboard.getName());

  const props = PropertiesService.getScriptProperties();

  Logger.log("SPREADSHEET_ID set  : " + Boolean(props.getProperty("SPREADSHEET_ID")));
  Logger.log("WEBHOOK_TOKEN set   : " + Boolean(props.getProperty("WEBHOOK_TOKEN")));
  Logger.log("WAHA_BASE_URL set   : " + Boolean(props.getProperty("WAHA_BASE_URL")));
  Logger.log("WAHA_API_KEY set    : " + Boolean(props.getProperty("WAHA_API_KEY")));
  Logger.log("REPORT_GROUP_ID set : " + Boolean(props.getProperty("REPORT_GROUP_ID")));

  const tickets = readTickets(wb.tickets);

  Logger.log("Total ticket: " + tickets.length);

  return "Diagnostic completed";

}

/** Menu Spreadsheet: Refresh dashboard, kirim ringkasan, diagnose. */
function onOpen() {

  SpreadsheetApp.getUi()
    .createMenu("🤖 Bot Engineering")
    .addItem("Refresh Dashboard", "refreshDashboardFromMenu")
    .addItem("Kirim Ringkasan Harian", "sendDailySummary")
    .addItem("Bersihkan Data Duplikat", "cleanupDuplicateKeys")
    .addSeparator()
    .addItem("Diagnostic", "diagnoseSpreadsheet")
    .addToUi();

}

function refreshDashboardFromMenu() {
  const wb = openWorkbook();
  rebuildDashboard(wb.dashboard, readTickets(wb.tickets), true);
  SpreadsheetApp.getUi().alert("Dashboard diperbarui.");
}

/** Bersihkan properties dedupe yang sudah lama. */
function cleanupDuplicateKeys() {

  const properties = PropertiesService.getScriptProperties();
  const all = properties.getProperties();

  const cutoff = Date.now() -
    CONFIG.DEDUPE_RETENTION_DAYS * 24 * 3600 * 1000;

  let removed = 0;

  Object.keys(all).forEach(function (key) {

    if (key.indexOf("WAHA_") !== 0) return;

    const stamp = Number(all[key]);

    if (!isNaN(stamp) && stamp < cutoff) {
      properties.deleteProperty(key);
      removed++;
    }

  });

  Logger.log("Property duplikat dihapus: " + removed);

  return removed;

}
