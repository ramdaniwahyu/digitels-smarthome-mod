/**
 * Logika perintah bot Engineering.
 *
 * Port dari `eng.js` (Google Apps Script + WAHA) ke Node.js murni,
 * tanpachemy ketergantungan Apps Script. Semua fungsi di sini bebas
 * efek samping; interaksi data dilakukan lewat `repo` yang di-inject.
 */

export const BOT_CONFIG = {
  TIMEZONE: "Asia/Makassar",

  COMMANDS: {
    ticket: { alias: ["ticket", "tiket"], type: "COMPLAIN" },
    maintenance: { alias: ["maintenance", "perbaikan", "servis"], type: "MAINTENANCE" },
    report: { alias: ["report", "laporan"], type: "REPORT" },
    status: { alias: ["status"], type: null },
    update: { alias: ["update", "perbarui"], type: null },
    pic: { alias: ["pic"], type: null },
    done: { alias: ["done", "selesai"], type: null },
    batal: { alias: ["batal", "cancel"], type: null },
    list: { alias: ["list", "daftar"], type: null },
    ringkasan: { alias: ["ringkasan", "summary", "rekap"], type: null },
    bantuan: { alias: ["bantuan", "help", "menu"], type: null },
    material: { alias: ["material", "stok"], type: null },
    usematerial: { alias: ["usematerial", "pakaimaterial"], type: null },
    addmaterial: { alias: ["addmaterial", "tambahmaterial"], type: null },
  },

  TICKET_ID_PREFIX: "tkt",

  STATUSES: ["BARU", "DIKERJAKAN", "MENUNGGU", "SELESAI", "DIBATALKAN"],

  ALLOWED_TRANSITIONS: {
    BARU: ["DIKERJAKAN", "MENUNGGU", "SELESAI", "DIBATALKAN"],
    DIKERJAKAN: ["MENUNGGU", "SELESAI", "DIBATALKAN"],
    MENUNGGU: ["DIKERJAKAN", "SELESAI", "DIBATALKAN"],
    SELESAI: [],
    DIBATALKAN: ["BARU"],
  },

  PRIORITIES: ["RENDAH", "NORMAL", "TINGGI"],

  MAX_CONTENT_LENGTH: 1000,
  MAX_TICKET_PHOTOS: 20,

  // Pengaturan default; bisa dioverride lewat collection bot_settings.
  DEFAULT_SETTINGS: {
    enabled: true,
    groupOnly: true,
    allowedGroupIds: [],
    allowedTokenSenderIds: [],
    tokenSourceGroupId: "",
    tokenSaveGroupId: "",
    prefix: "#",
    mentionSender: true,
    reportGroupId: "",
    dailySummaryEnabled: true,
    dailySummaryHour: 18,
    dailySummaryMinute: 0,
    autoReplyEnabled: true,
    autoReplyText: "",
    dedupeRetentionDays: 30,
  },
};

/* ------------------------------------------------------------------ *
 * Utilities
 * ------------------------------------------------------------------ */

/** Format tanggal waktu lokal (timezone config). */
export function nowLocal(timezone = BOT_CONFIG.TIMEZONE, date = new Date()) {
  return formatDate(date, timezone, "yyyy-MM-dd HH:mm:ss");
}

export function formatDate(date, timezone, pattern) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const map = {};
  for (const part of parts) map[part.type] = part.value;
  // Intl memakai "24" untuk tengah malam pada locale en-CA.
  if (map.hour === "24") map.hour = "00";

  return pattern
    .replace("yyyy", map.year)
    .replace("MM", map.month)
    .replace("dd", map.day)
    .replace("HH", map.hour)
    .replace("mm", map.minute)
    .replace("ss", map.second);
}

export function todayKey(timezone = BOT_CONFIG.TIMEZONE, date = new Date()) {
  return formatDate(date, timezone, "yyyy-MM-dd");
}

/** Waktu lokal (jam/menit/detik + tanggal) pada timezone tertentu. */
export function nowInTimezone(date = new Date(), timezone = BOT_CONFIG.TIMEZONE) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const map = {};
  for (const part of parts) map[part.type] = part.value;
  if (map.hour === "24") map.hour = "00";

  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

export function monthYearKey(timezone = BOT_CONFIG.TIMEZONE, date = new Date()) {
  return formatDate(date, timezone, "MMyyyy");
}

/** Bersihkan teks: rapikan spasi, potong panjang. */
export function cleanText(text, maxLength) {
  let out = String(text == null ? "" : text)
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();

  const max = maxLength || BOT_CONFIG.MAX_CONTENT_LENGTH;

  if (out.length > max) {
    out = out.substring(0, max - 3) + "...";
  }

  return out;
}

/** Ambil nomor telepon saja (tanpa @c.us / @g.us). */
export function phoneOf(value) {
  return String(value || "").replace(/[^0-9]/g, "");
}

/** Potongan teks untuk tampilan ringkas. */
export function shortText(text, length) {
  const clean = cleanText(text, 100000).replace(/\n/g, " ");
  const max = length || 60;
  return clean.length > max ? clean.substring(0, max - 3) + "..." : clean;
}

/** Normalisasi status dari input user. */
export function normalizeStatus(text) {
  const raw = String(text || "").trim().toUpperCase().replace(/\s+/g, "_");
  const alias = {
    BARU: "BARU",
    NEW: "BARU",
    DIKERJAKAN: "DIKERJAKAN",
    DIBERJAKAN: "DIKERJAKAN",
    KERJA: "DIKERJAKAN",
    PROGRESS: "DIKERJAKAN",
    MENUNGGU: "MENUNGGU",
    WAITING: "MENUNGGU",
    SELESAI: "SELESAI",
    DONE: "SELESAI",
    CLOSED: "SELESAI",
    DIBATALKAN: "DIBATALKAN",
    BATAL: "DIBATALKAN",
    CANCEL: "DIBATALKAN",
  };
  return alias[raw] || "";
}

/** Parse prefix prioritas "[tinggi]". */
export function parsePriority(content) {
  const match = String(content).match(/^\s*\[(tinggi|urgent|tingkat|low|rendah)\]\s*/i);

  if (!match) {
    return { priority: "NORMAL", content: cleanText(content) };
  }

  const tag = match[1].toLowerCase();
  const priority = tag === "tinggi" || tag === "urgent" || tag === "tingkat" ? "TINGGI" : "RENDAH";

  return {
    priority,
    content: cleanText(content.replace(match[0], "")),
  };
}

/** Cocokkan alias perintah -> { command, def }. */
export function resolveCommand(rawCommand) {
  const normalized = String(rawCommand || "").toLowerCase();
  for (const key of Object.keys(BOT_CONFIG.COMMANDS)) {
    const def = BOT_CONFIG.COMMANDS[key];
    if (def.alias.includes(normalized)) return { command: key, def };
  }
  return { command: "", def: null };
}

/** Parse pesan "#perintah isi" atau "/perintah isi". */
export function parseMessage(text, prefix = "#") {
  const raw = String(text || "").trim();
  const marks = [...new Set([String(prefix || "#"), "#", "/"])]
    .sort((left, right) => right.length - left.length);
  const mark = marks.find((candidate) => raw.toLowerCase().startsWith(candidate.toLowerCase()));
  if (!mark) return { ok: false, reason: "no_command" };
  const body = raw.slice(mark.length).replace(/^\s+/, "");
  const match = body.match(/^([a-zA-Z0-9_-]+)\s*([\s\S]*)$/);
  if (!match) return { ok: false, reason: "no_command" };
  return {
    ok: true,
    prefix: mark,
    rawCommand: match[1].toLowerCase(),
    content: cleanText(match[2] || ""),
  };
}

function takeTicketId(parts, ctx) {
  if (/^tkt\d+$/i.test(parts[0] || "")) return parts.shift();
  const replyTicketId = String(ctx?.replyTicketId || "").trim();
  return /^tkt\d+$/i.test(replyTicketId) ? replyTicketId : "";
}

function ticketIdHint(ctx) {
  return ctx?.hasQuotedMessage
    ? "\nBalas pesan bot yang berisi satu ID ticket, atau tulis ID ticket setelah perintah."
    : "";
}

/* ------------------------------------------------------------------ *
 * Balasan & ringkasan
 * ------------------------------------------------------------------ */

export function helpText() {
  return [
    "*🤖 Bot Engineering - bantuan perintah*",
    "",
    "Perintah dapat diawali # atau /.",
    "#ticket <isi>         - catat komplain tamu (alias: #tiket)",
    "#maintenance <isi>    - catat pekerjaan/perbaikan",
    "#report <isi>         - catat laporan/catatan",
    "#status <ID> [status] - lihat atau ubah status ticket",
    "#update <ID> <catatan> - tambah progress; foto dapat dilampirkan",
    "#pic <ID> <nama>      - tentukan PIC",
    "#done <ID> [catatan]  - selesaikan ticket; foto boleh dilampirkan",
    "#selesai              - alias #done",
    "#batal <ID> [alasan]  - batalkan ticket",
    "Balas pesan bot berisi satu ID ticket untuk #status, #update, #pic, #done, atau #batal tanpa mengetik ulang ID.",
    "#list [status]        - daftar ticket aktif (BARU, DIKERJAKAN, MENUNGGU)",
    "#ringkasan            - rekap pekerjaan",
    "#material [kata kunci] - daftar material (ID, nama, sisa stok)",
    "#usematerial <ID> <jumlah> [<ID> <jumlah> ...] <room/lokasi> - kurangi stok material yang dipakai",
    "#addmaterial <nama> <jumlah> - tambah material baru (ID dibuat otomatis)",
    "#<ruangan> <nominal> <keperluan> - catat pembelian token (contoh: #Kamar 203 20k isi token AC)",
    "#help                 - tampilkan pesan ini (alias: #bantuan)",
    "",
    "Status: BARU, DIKERJAKAN, MENUNGGU, SELESAI, DIBATALKAN",
    "Contoh: #ticket [tinggi] AC kamar 203 tidak dingin",
  ].join("\n");
}

/** Hitung statistik ticket. */
export function computeStats(tickets, timezone = BOT_CONFIG.TIMEZONE) {
  const stats = {
    total: tickets.length,
    byStatus: {},
    byType: {},
    byMonth: {},
    byPic: {},
    todayCreated: 0,
    todayClosed: 0,
    open: 0,
  };

  BOT_CONFIG.STATUSES.forEach((s) => {
    stats.byStatus[s] = 0;
  });
  stats.byType.COMPLAIN = 0;
  stats.byType.MAINTENANCE = 0;
  stats.byType.REPORT = 0;

  const today = todayKey(timezone);

  for (const ticket of tickets) {
    const status = normalizeStatus(ticket.status) || String(ticket.status || "BARU").toUpperCase();
    const type = String(ticket.type || "").toUpperCase();
    const pic = String(ticket.pic || "").trim() || "Unassigned";
    const created = String(ticket.created_at || "").substring(0, 10);
    const closed = String(ticket.closed_at || "").substring(0, 10);

    stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;
    stats.byType[type] = (stats.byType[type] || 0) + 1;
    stats.byPic[pic] = (stats.byPic[pic] || 0) + 1;

    const month = created.substring(0, 7);
    if (month) stats.byMonth[month] = (stats.byMonth[month] || 0) + 1;

    if (created === today) stats.todayCreated += 1;
    if (closed === today) stats.todayClosed += 1;

    if (status !== "SELESAI" && status !== "DIBATALKAN") stats.open += 1;
  }

  return stats;
}

/** Teks ringkasan (dipakai juga untuk pesan harian). */
export function summaryText(tickets, title, timezone = BOT_CONFIG.TIMEZONE) {
  const stats = computeStats(tickets, timezone);
  const today = todayKey(timezone);

  const lines = [];
  lines.push(`*${title || "Ringkasan Engineering"}*`);
  lines.push(`Tanggal: ${today}`);
  lines.push("");
  lines.push(`Total ticket : ${stats.total}`);
  lines.push(`Baru         : ${stats.byStatus.BARU || 0}`);
  lines.push(`Dikerjakan   : ${stats.byStatus.DIKERJAKAN || 0}`);
  lines.push(`Menunggu     : ${stats.byStatus.MENUNGGU || 0}`);
  lines.push(`Selesai      : ${stats.byStatus.SELESAI || 0}`);
  lines.push(`Dibatalkan   : ${stats.byStatus.DIBATALKAN || 0}`);
  lines.push(`Open         : ${stats.open}`);
  lines.push("");
  lines.push(`Komplain     : ${stats.byType.COMPLAIN || 0}`);
  lines.push(`Maintenance  : ${stats.byType.MAINTENANCE || 0}`);
  lines.push(`Laporan      : ${stats.byType.REPORT || 0}`);

  const todayTickets = tickets.filter((t) => String(t.created_at || "").substring(0, 10) === today);

  if (todayTickets.length) {
    lines.push("");
    lines.push(`*Ticket hari ini (${todayTickets.length})*`);
    for (const ticket of todayTickets.slice(-8)) {
      const status = normalizeStatus(ticket.status) || ticket.status;
      lines.push(`-${ticket.ticket_id} [${status}] ${shortText(ticket.content, 45)}`);
    }
  }

  return lines.join("\n");
}

/* ------------------------------------------------------------------ *
 * Aksi ticket
 * ------------------------------------------------------------------ */

async function createTicket(ctx, type, rawContent, repo) {
  const parsed = parsePriority(rawContent);

  if (!parsed.content) {
    return {
      replyText:
        "Isi ticket tidak boleh kosong.\nContoh: #ticket AC kamar 203 tidak dingin",
      result: { ok: false },
    };
  }

  const duplicate = await repo.findDuplicateTicket({
    messageId: ctx.messageId,
    chatId: ctx.chatId,
    senderId: ctx.sourceSenderId,
    rawMessage: ctx.sourceMessage,
  });
  if (duplicate) {
    return {
      replyText: `ℹ️ Pesan ini sudah tercatat sebagai ticket *${duplicate.ticket_id}*.${ctx.photo ? `\nLampiran tidak ditambahkan. Kirim dengan caption #update ${duplicate.ticket_id} foto tambahan.` : ""}`,
      result: { ok: true, duplicate: true, ticketId: duplicate.ticket_id, status: "DUPLIKAT" },
    };
  }

  const ticketId = await repo.nextTicketId(type, new Date(), ctx.timezone);
  const stamp = nowLocal(ctx.timezone);

  const ticket = {
    ticket_id: ticketId,
    type,
    status: "BARU",
    priority: parsed.priority,
    content: parsed.content,
    reporter: ctx.sender,
    reporter_phone: ctx.phone,
    group_id: ctx.groupId,
    group_name:
      ctx.groupName ||
      (String(ctx.groupId || "").endsWith("@g.us") ? "Grup WhatsApp" : "Chat pribadi"),
    pic: "",
    created_at: stamp,
    updated_at: stamp,
    resolution: "",
    closed_at: "",
    updated_by: ctx.sender,
    message_id: ctx.messageId || "",
    source_sender_id: ctx.sourceSenderId || "",
    source_message: ctx.sourceMessage || "",
    source_recorded_at: new Date().toISOString(),
    updates: "",
    ...(ctx.photo ? { photos: [ctx.photo] } : {}),
  };

  const created = await repo.createTicket(ticket);
  if (!created) throw new Error("Ticket tidak tersimpan.");

  const lines = [];
  lines.push(`✅ *Ticket tercatat*`);
  lines.push(`ID       : ${ticketId}`);
  lines.push(`Isi      : ${parsed.content}`);
  lines.push("Status   : BARU");
  lines.push(`Prioritas: ${parsed.priority}`);
  lines.push(`Pelapor  : ${ctx.sender}`);
  lines.push(`Waktu    : ${stamp}`);
  lines.push("");
  lines.push(`Lacak dengan: #status ${ticketId}`);

  return {
    replyText: lines.join("\n"),
    result: {
      ok: true,
      ticketId,
      status: "BARU",
      pic: "",
      ticketAnnouncement: {
        ticket_id: ticket.ticket_id,
        type: ticket.type,
        content: ticket.content,
      },
    },
  };
}

async function showTicket(ctx, ticketId, repo) {
  const ticket = await repo.findTicket(ticketId);

  if (!ticket) {
    return {
      replyText: `❌ Ticket ${ticketId} tidak ditemukan.\nGunakan #list untuk melihat daftar ticket.`,
      result: { ok: false },
    };
  }

  const lines = [];
  lines.push(`*🎫 ${ticket.ticket_id}*`);
  lines.push(`Tipe      : ${ticket.type}`);
  lines.push(`Status    : ${ticket.status}`);
  lines.push(`Prioritas : ${ticket.priority}`);
  lines.push(`Isi       : ${ticket.content}`);
  lines.push(`Pelapor   : ${ticket.reporter}`);
  lines.push(`PIC       : ${ticket.pic || "-"}`);
  lines.push(`Dibuat    : ${ticket.created_at}`);
  lines.push(`Diupdate  : ${ticket.updated_at}`);
  if (ticket.resolution) lines.push(`Resolusi  : ${ticket.resolution}`);
  const updates = String(ticket.updates || "").split(/\r?\n/).filter(Boolean);
  if (updates.length) {
    lines.push(`Riwayat update (${Math.min(updates.length, 5)} terbaru):`);
    for (const update of updates.slice(-5)) lines.push(`- ${update}`);
  }
  const progressUpdates = Array.isArray(ticket.progress_updates) ? ticket.progress_updates : [];
  if (progressUpdates.length) {
    lines.push(`Laporan progress (${Math.min(progressUpdates.length, 5)} terbaru):`);
    for (const update of progressUpdates.slice(-5)) {
      lines.push(`- ${update.created_at} — ${update.author}: ${update.note}`);
      if (update.photos?.length) lines.push(`  Dokumentasi: ${update.photos.length} foto`);
    }
  }

  return {
    replyText: lines.join("\n"),
    result: { ok: true, ticketId: ticket.ticket_id, status: ticket.status, pic: ticket.pic || "" },
  };
}

async function changeStatus(ctx, ticketId, newStatus, note, repo, photos = []) {
  const ticket = await repo.findTicket(ticketId);

  if (!ticket) {
    return { replyText: `❌ Ticket ${ticketId} tidak ditemukan.`, result: { ok: false } };
  }

  const current = normalizeStatus(ticket.status) || String(ticket.status || "BARU").toUpperCase();

  if (current === newStatus) {
    return {
      replyText: `ℹ️ Ticket ${ticket.ticket_id} sudah berstatus ${current}.`,
      result: { ok: true, ticketId: ticket.ticket_id, status: current, pic: ticket.pic || "" },
    };
  }

  const allowed = BOT_CONFIG.ALLOWED_TRANSITIONS[current] || [];

  if (!allowed.includes(newStatus)) {
    return {
      replyText:
        `❌ Status ${current} tidak bisa diubah ke ${newStatus}.\n` +
        `Pilihan: ${allowed.length ? allowed.join(", ") : "(tidak ada)"}`,
      result: { ok: false },
    };
  }

  const patch = {
    status: newStatus,
    updated_at: nowLocal(ctx.timezone),
    updated_by: ctx.sender,
  };

  if (newStatus === "SELESAI" || newStatus === "DIBATALKAN") {
    patch.closed_at = patch.updated_at;
  }
  if (note) patch.resolution = cleanText(note, 500);

  let updated = null;
  if (newStatus === "SELESAI" && photos.length) {
    updated = await repo.completeTicket(ticket.ticket_id, {
      note: cleanText(note, 500),
      author: ctx.sender,
      author_phone: ctx.phone,
      group_id: ctx.groupId,
      created_at: patch.updated_at,
      message_id: ctx.messageId,
      photos,
    });
    if (!updated) {
      return { replyText: `❌ Ticket ${ticket.ticket_id} gagal diselesaikan dan foto tidak tersimpan.`, result: { ok: false } };
    }
  } else {
    await repo.updateTicket(ticket.ticket_id, patch);
  }

  const lines = [];
  lines.push(`🔄 *${ticket.ticket_id}* → ${newStatus}`);
  if (note) lines.push(`Catatan: ${cleanText(note, 200)}`);
  if (photos.length) lines.push(`Dokumentasi penyelesaian: ${photos.length} foto`);
  lines.push(`Diperbarui oleh: ${ctx.sender}`);

  return {
    replyText: lines.join("\n"),
    result: {
      ok: true,
      ticketId: ticket.ticket_id,
      status: newStatus,
      pic: ticket.pic || "",
      updateId: updated?.progress_updates?.at(-1)?.id || "",
      photoCount: photos.length,
    },
  };
}

async function assignPic(ctx, ticketId, picName, repo) {
  const ticket = await repo.findTicket(ticketId);

  if (!ticket) {
    return { replyText: `❌ Ticket ${ticketId} tidak ditemukan.`, result: { ok: false } };
  }

  const clean = cleanText(picName, 80);

  if (!clean) {
    return { replyText: "Format: #pic <ID> <nama PIC>", result: { ok: false } };
  }

  await repo.updateTicket(ticket.ticket_id, {
    pic: clean,
    updated_at: nowLocal(ctx.timezone),
    updated_by: ctx.sender,
  });

  return {
    replyText: `👤 PIC ${ticket.ticket_id} → ${clean}`,
    result: { ok: true, ticketId: ticket.ticket_id, pic: clean },
  };
}

async function addTicketUpdate(ctx, ticketId, rawNote, repo) {
  const ticket = await repo.findTicket(ticketId);

  if (!ticket) {
    return { replyText: `❌ Ticket ${ticketId} tidak ditemukan.`, result: { ok: false } };
  }

  const note = cleanText(rawNote, 500).replace(/\s+/g, " ");
  if (!note) {
    return {
      replyText:
        "Format: #update <ID> <catatan progress> [lampiran foto]\n" +
        "Contoh: #update tkt1220261 AC sudah dicek, menunggu sparepart",
      result: { ok: false },
    };
  }

  const updatedAt = nowLocal(ctx.timezone);
  const updated = await repo.createTicketUpdate(ticket.ticket_id, {
    note,
    author: ctx.sender,
    author_phone: ctx.phone,
    group_id: ctx.groupId,
    created_at: updatedAt,
    message_id: ctx.messageId,
    photos: Array.isArray(ctx.photos) ? ctx.photos : [],
  });

  if (!updated) {
    return { replyText: `❌ Ticket ${ticket.ticket_id} tidak dapat diperbarui.`, result: { ok: false } };
  }

  const photoCount = Array.isArray(ctx.photos) ? ctx.photos.length : 0;
  return {
    replyText:
      `📝 Update ticket *${ticket.ticket_id}* dicatat.\n` +
      `Status: ${normalizeStatus(ticket.status) || ticket.status}\nCatatan: ${note}\nDiperbarui oleh: ${ctx.sender}` +
      (photoCount ? `\nDokumentasi: ${photoCount} foto` : ""),
    result: {
      ok: true,
      ticketId: ticket.ticket_id,
      status: ticket.status,
      pic: ticket.pic || "",
      updateId: updated.progress_updates?.at(-1)?.id || "",
      photoCount,
    },
  };
}

async function listTickets(ctx, statusFilter, repo) {
  const activeStatuses = ["BARU", "DIKERJAKAN", "MENUNGGU"];
  if (statusFilter && !activeStatuses.includes(statusFilter)) {
    return {
      replyText: "#list hanya menampilkan ticket aktif: BARU, DIKERJAKAN, atau MENUNGGU.",
      result: { ok: false },
    };
  }
  const all = await repo.listTickets();
  const filtered = all.filter((ticket) => {
    const status = normalizeStatus(ticket.status) || String(ticket.status || "").toUpperCase();
    return activeStatuses.includes(status) && (!statusFilter || status === statusFilter);
  });

  if (!filtered.length) {
    return {
      replyText: statusFilter
        ? `Tidak ada ticket berstatus ${statusFilter}.`
        : "Tidak ada ticket terbuka.",
      result: { ok: true },
    };
  }

  const recent = filtered.slice().sort((left, right) =>
    String(right.created_at || "").localeCompare(String(left.created_at || "")),
  );
  const lines = [];
  lines.push(statusFilter
    ? `*📋 Ticket berstatus ${statusFilter} (${recent.length})*`
    : `*📋 Semua ticket terbuka (${recent.length})*`);
  for (const ticket of recent) {
    const status = normalizeStatus(ticket.status) || ticket.status;
    lines.push(
      "",
      `🎫 *${ticket.ticket_id}*`,
      `Isi: ${ticket.content || "-"}`,
      `Status: ${status} · Prioritas: ${ticket.priority || "NORMAL"}`,
      `PIC: ${ticket.pic || "Belum ditentukan"}`,
      `Dibuat: ${ticket.created_at || "-"}`,
    );
  }

  return { replyText: lines.join("\n"), result: { ok: true } };
}

/* ------------------------------------------------------------------ *
 * Material
 * ------------------------------------------------------------------ */

export function formatMaterialId(number) {
  return `M${String(number).padStart(3, "0")}`;
}

/** "m5", "M005" atau "5" -> "M005"; selain itu string kosong. */
export function normalizeMaterialId(value) {
  const match = String(value || "").trim().match(/^m?(\d+)$/i);
  return match ? formatMaterialId(Number(match[1])) : "";
}

export function nextMaterialId(materials) {
  const highest = materials.reduce((max, item) => {
    const match = String(item.item_id || "").match(/^M(\d+)$/i);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return formatMaterialId(highest + 1);
}

function parseMaterialQuantity(value) {
  if (!/^\d+(?:[.,]\d+)?$/.test(String(value || ""))) return null;
  return Number(String(value).replace(",", "."));
}

export function formatQuantity(value) {
  return String(Math.round((Number(value) || 0) * 1000) / 1000);
}

function materialLine(item) {
  return `${item.item_id} | ${item.name} | ${formatQuantity(item.stock)}`;
}

async function showMaterials(content, repo) {
  const query = String(content || "").trim().toLowerCase();
  const all = (await repo.listMaterials())
    .slice()
    .sort((left, right) => String(left.item_id).localeCompare(String(right.item_id), "en", { numeric: true }));
  const items = query
    ? all.filter((item) => `${item.item_id} ${item.name}`.toLowerCase().includes(query))
    : all;
  if (!items.length) {
    return {
      replyText: query ? `Material "${query}" tidak ditemukan.` : "Belum ada data material.",
      result: { ok: true },
    };
  }
  return {
    replyText: [
      `*📦 Material${query ? ` "${query}"` : ""} (${items.length})*`,
      "ID | Nama | Sisa",
      ...items.map(materialLine),
      "",
      "Pakai: #usematerial <ID> <jumlah> <room/lokasi>",
    ].join("\n"),
    result: { ok: true },
  };
}

async function useMaterials(content, repo) {
  const usage =
    "Format: #usematerial <ID> <jumlah> [<ID> <jumlah> ...] <lokasi/room>\n" +
    "Contoh: #usematerial M001 2 M005 1 kamar 203";
  const parts = String(content || "").split(/\s+/).filter(Boolean);

  const requests = [];
  let index = 0;
  while (index + 1 < parts.length) {
    const itemId = normalizeMaterialId(parts[index]);
    const quantity = parseMaterialQuantity(parts[index + 1]);
    if (!itemId || !quantity) break;
    requests.push({ itemId, quantity });
    index += 2;
  }
  const location = cleanText(parts.slice(index).join(" "), 120);
  if (!requests.length) return { replyText: usage, result: { ok: false } };
  if (!location) {
    return { replyText: `❌ Lokasi/room penggunaan wajib diisi di akhir perintah.\n${usage}`, result: { ok: false } };
  }
  const byId = new Map((await repo.listMaterials()).map((item) => [item.item_id, { ...item }]));
  for (const { itemId, quantity } of requests) {
    const item = byId.get(itemId);
    if (!item) return { replyText: `❌ Material ${itemId} tidak ditemukan. Cek ID dengan #material.`, result: { ok: false } };
    if (quantity > Number(item.stock || 0)) {
      return {
        replyText: `❌ Stok ${item.item_id} ${item.name} tidak cukup (sisa ${formatQuantity(item.stock)}, diminta ${formatQuantity(quantity)}). Tidak ada stok yang diubah.`,
        result: { ok: false },
      };
    }
    item.stock = Number(item.stock || 0) - quantity;
    item.used = Number(item.used || 0) + quantity;
    item.usedNow = (item.usedNow || 0) + quantity;
  }

  const lines = [];
  for (const item of byId.values()) {
    if (!item.usedNow) continue;
    await repo.updateMaterial(item.item_id, {
      used: item.used,
      stock: item.stock,
      updated_at: new Date().toISOString(),
    });
    lines.push(`${item.item_id} ${item.name}: dipakai ${formatQuantity(item.usedNow)}, sisa ${formatQuantity(item.stock)}`);
  }
  return { replyText: `✅ Stok material diperbarui.\nLokasi: ${location}\n${lines.join("\n")}`, result: { ok: true } };
}

async function addMaterial(content, repo) {
  const usage = "Format: #addmaterial <nama material> <jumlah>\nContoh: #addmaterial lampu led 12 watt 20";
  const parts = String(content || "").split(/\s+/).filter(Boolean);
  const quantity = parseMaterialQuantity(parts.pop());
  const name = cleanText(parts.join(" "), 120);
  if (!name || quantity === null) return { replyText: usage, result: { ok: false } };

  const materials = await repo.listMaterials();
  const duplicate = materials.find((item) => String(item.name).trim().toLowerCase() === name.toLowerCase());
  if (duplicate) {
    return {
      replyText: `❌ Material "${duplicate.name}" sudah ada dengan ID ${duplicate.item_id}. Pakai #usematerial atau ubah stok lewat website.`,
      result: { ok: false },
    };
  }

  const itemId = nextMaterialId(materials);
  await repo.createMaterial({
    item_id: itemId,
    name,
    stock_in: quantity,
    used: 0,
    stock: quantity,
    updated_at: new Date().toISOString(),
  });
  return {
    replyText: `✅ Material baru tercatat.\nID: ${itemId}\nNama: ${name}\nJumlah: ${formatQuantity(quantity)}`,
    result: { ok: true },
  };
}

/**
 * Terjemahkan perintah menjadi aksi.
 *
 * @param {object} ctx  konteks pesan (sender, phone, groupId, messageId)
 * @param {string} command kunci perintah canonical
 * @param {object} def definisi perintah
 * @param {string} content isi setelah perintah
 * @param {object} repo repository ticket
 */
export async function dispatchCommand(ctx, command, def, content, repo) {
  switch (command) {
    case "ticket":
    case "maintenance":
    case "report":
      return createTicket(ctx, def.type, content, repo);

    case "status": {
      const parts = content.split(/\s+/).filter(Boolean);
      const ticketId = takeTicketId(parts, ctx);
      const statusArg = normalizeStatus(parts.join(" "));

      if (!ticketId) {
        return {
          replyText:
            "Format: #status <ID> [status baru]\nContoh: #status tkt1220261 DIKERJAKAN" +
            ticketIdHint(ctx),
          result: { ok: false },
        };
      }

      if (statusArg) {
        const res = await changeStatus(ctx, ticketId, statusArg, "", repo);
        return { ...res, result: { ...res.result, status: res.result?.status || statusArg, recorded: true } };
      }

      return showTicket(ctx, ticketId, repo);
    }

    case "update": {
      const parts = content.split(/\s+/).filter(Boolean);
      const ticketId = takeTicketId(parts, ctx);
      const note = parts.join(" ");

      if (!ticketId || !note) {
        return {
          replyText:
            "Format: #update <ID> <catatan progress> [lampiran foto]\n" +
            "Contoh: #update tkt1220261 AC sudah dicek, menunggu sparepart" +
            ticketIdHint(ctx),
          result: { ok: false },
        };
      }

      return addTicketUpdate(ctx, ticketId, note, repo);
    }

    case "pic": {
      const parts = content.split(/\s+/).filter(Boolean);
      const ticketId = takeTicketId(parts, ctx);
      const picName = parts.join(" ");

      if (!ticketId || !picName) {
        return {
          replyText:
            "Format: #pic <ID> <nama PIC>\nContoh: #pic tkt1220261 Budi Santoso" +
            ticketIdHint(ctx),
          result: { ok: false },
        };
      }

      return assignPic(ctx, ticketId, picName, repo);
    }

    case "done": {
      const parts = content.split(/\s+/).filter(Boolean);
      const ticketId = takeTicketId(parts, ctx);
      const note = parts.join(" ");

      if (!ticketId) {
        return {
          replyText:
            "Format: #done <ID> [catatan] [foto]\nContoh: #done tkt1220261 AC sudah diganti" +
            ticketIdHint(ctx),
          result: { ok: false },
        };
      }

      return changeStatus(ctx, ticketId, "SELESAI", note, repo, ctx.photos || []);
    }

    case "batal": {
      const parts = content.split(/\s+/).filter(Boolean);
      const ticketId = takeTicketId(parts, ctx);
      const note = parts.join(" ");

      if (!ticketId) {
        return {
          replyText:
            "Format: #batal <ID> [alasan]\nContoh: #batal tkt1220261 tamu pindah kamar" +
            ticketIdHint(ctx),
          result: { ok: false },
        };
      }

      return changeStatus(ctx, ticketId, "DIBATALKAN", note, repo);
    }

    case "list": {
      const statusArg = normalizeStatus(content);
      if (content.trim() && !statusArg) {
        return {
          replyText: "Status tidak dikenal. Gunakan #list, #list BARU, #list DIKERJAKAN, atau #list MENUNGGU.",
          result: { ok: false },
        };
      }
      return listTickets(ctx, statusArg, repo);
    }

    case "ringkasan": {
      const tickets = await repo.listTickets();
      return {
        replyText: summaryText(tickets, "Ringkasan Engineering", ctx.timezone),
        result: { ok: true },
      };
    }

    case "material":
      return showMaterials(content, repo);

    case "usematerial":
      return useMaterials(content, repo);

    case "addmaterial":
      return addMaterial(content, repo);

    case "bantuan":
      return { replyText: helpText(), result: { ok: true } };

    default:
      return { replyText: helpText(), result: { ok: false } };
  }
}
