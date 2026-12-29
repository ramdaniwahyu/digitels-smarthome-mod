import assert from "node:assert/strict";
import test from "node:test";

import { matchesBotGroupSearch, renderBotPage } from "../src/features/botPage.js";
import { renderBotInboxPage } from "../src/features/botInboxPage.js";
import { renderPublicNav } from "../src/features/publicNav.js";
import { botTicketReportPhotos, botTicketReportRows } from "../src/features/botTicketReport.js";

const ui = {
  brandLogo() {
    return "<span>logo</span>";
  },
  escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  },
  icon(name) {
    return `<i>${name}</i>`;
  },
  chip(label) {
    return `<span>${label}</span>`;
  },
};

function render(status, busy = false, tickets = [], tab = "dashboard", query = "", role = null, selectedTicketIds = [], ticketPagination = {}) {
  return renderBotPage({
    state: {
      currentUser: role ? { role } : null,
      bot: {
        status,
        busy,
        tickets,
        tab,
        query,
        selectedTicketIds,
        ticketPagination,
        logs: [],
        stats: {},
        settings: {},
      },
    },
    ui,
  });
}

test("pemulihan riwayat hanya tersedia untuk admin dan menampilkan laporan konflik", () => {
  const html = renderBotPage({
    state: {
      currentUser: { role: "admin" },
      bot: {
        tab: "history",
        whatsappGroups: [{ id: "g@g.us", name: "<Grup>" }],
        ticketHistory: { status: "failed", error: "<gagal>", groups: [], results: [], issues: [{ kind: "ticket_conflict", ticket_id: "tkt123" }] },
      },
    },
    ui,
  });
  assert.match(html, /data-bot-history-form/);
  assert.match(html, /nomor ticket berbenturan/);
  assert.match(html, /&lt;gagal&gt;/);
  assert.match(html, /&lt;Grup&gt;/);
  const nonAdmin = render({}, false, [], "history");
  assert.doesNotMatch(nonAdmin, /data-bot-history-form/);
  assert.doesNotMatch(nonAdmin, /data-bot-tab="history"/);
});

test("konfirmasi dan status pengiriman pemulihan terlihat tanpa dialog browser", () => {
  const groups = [{ id: "1@g.us", name: "Grup" }];
  const state = { currentUser: { role: "admin" }, bot: {
    tab: "history", whatsappGroups: groups,
    ticketHistoryConfirming: true,
  } };
  const confirmHtml = renderBotPage({ state, ui });
  assert.match(confirmHtml, /data-bot-history-form novalidate/);
  assert.match(confirmHtml, /data-bot-history-confirm/);
  assert.match(confirmHtml, /data-bot-history-cancel/);
  state.bot.ticketHistoryConfirming = false;
  state.bot.ticketHistoryStarting = true;
  state.bot.ticketHistoryStartingSlow = true;
  const waitingHtml = renderBotPage({ state, ui });
  assert.match(waitingHtml, /Status: memulai/);
  assert.match(waitingHtml, /Server belum merespons/);
  assert.match(waitingHtml, /type="submit" disabled/);
});

test("pengaturan menampilkan QR saat pairing dan mengunci aksi mulai", () => {
  const html = render({
    state: "AUTH_REQUIRED",
    qr: "data:image/png;base64,abc",
    module_available: true,
  }, false, [], "settings");

  assert.match(html, /Status dan Koneksi/);
  assert.match(html, /Tautkan WhatsApp dari HP/);
  assert.match(html, /src="data:image\/png;base64,abc"/);
  assert.match(html, /data-bot-action="start" disabled/);
  assert.match(html, /data-bot-action="logout"/);
});

test("pengaturan memberi status koneksi dan tombol saat terputus", () => {
  const html = render({ state: "DISCONNECTED", module_available: true }, false, [], "settings");

  assert.match(html, /Sesi WhatsApp sedang tidak aktif/);
  assert.match(html, /data-bot-action="start"/);
  assert.match(html, /data-bot-action="stop" disabled/);
  assert.match(html, /data-bot-action="logout"/);
});

test("pengaturan menunggu QR tanpa menghilangkan petunjuk pairing", () => {
  const html = render({ state: "AUTH_REQUIRED", qr: "", module_available: true }, false, [], "settings");

  assert.match(html, /Menyiapkan kode QR/);
  assert.match(html, /Perangkat tertaut/);
});

test("admin melihat tombol untuk menghapus sesi lama dan pairing ulang", () => {
  const adminHtml = render({ state: "AUTHENTICATED", module_available: true }, false, [], "settings", "", "admin");
  const userHtml = render({ state: "AUTHENTICATED", module_available: true }, false, [], "settings");

  assert.match(adminHtml, /data-bot-action="reset"/);
  assert.match(adminHtml, /Hapus sesi lama & QR baru/);
  assert.doesNotMatch(userHtml, /data-bot-action="reset"/);
});

test("admin dapat memindai Google Cast dan memilih speaker, non-admin tidak melihat scanner", () => {
  const adminHtml = renderBotPage({
    state: {
      currentUser: { role: "admin" },
      bot: {
        status: { state: "READY", module_available: true },
        tab: "settings",
        settings: { googleNestIp: "192.168.1.55" },
        googleNestDevices: [
          { name: "Nest Hub", address: "192.168.1.55" },
          { name: "<script>alert(1)</script>", address: "192.168.1.56" },
        ],
        logs: [],
        stats: {},
      },
    },
    ui,
  });
  const userHtml = renderBotPage({
    state: {
      currentUser: { role: "user" },
      bot: { status: { state: "READY" }, tab: "settings", settings: {}, logs: [], stats: {} },
    },
    ui,
  });

  assert.match(adminHtml, /data-bot-google-nest-scan/);
  assert.match(adminHtml, /Speaker aktif: <strong>192\.168\.1\.55<\/strong>/);
  assert.match(adminHtml, /data-bot-google-nest-use="192\.168\.1\.56"/);
  assert.match(adminHtml, /data-bot-google-nest-manual-form/);
  assert.match(adminHtml, /data-bot-google-nest-manual-ip value="192\.168\.1\.55"/);
  assert.match(adminHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(adminHtml, /<strong><script>/);
  assert.doesNotMatch(userHtml, /data-bot-google-nest-scan/);
  assert.doesNotMatch(userHtml, /data-bot-google-nest-manual-form/);
});

test("halaman tickets menampilkan navigasi server-side dengan 10 item per halaman", () => {
  const html = render(
    { state: "READY", module_available: true },
    false,
    Array.from({ length: 10 }, (_, index) => ({
      ticket_id: `tkt122026${index + 1}`,
      status: "BARU",
      type: "COMPLAIN",
      content: `Ticket ${index + 1}`,
    })),
    "tickets",
    "",
    null,
    [],
    { page: 2, perPage: 10, totalPages: 3, totalItems: 25 },
  );

  assert.match(html, /data-bot-ticket-count data-total="25">10 dari 25 ticket/);
  assert.match(html, /data-bot-ticket-pagination/);
  assert.match(html, /Halaman 2 dari 3 · 11-20 dari 25/);
  assert.match(html, /data-bot-ticket-page="1"/);
  assert.match(html, /data-bot-ticket-page="3"/);
});

test("halaman bot menyediakan target DOM terpisah untuk pembaruan polling", () => {
  const dashboard = render({ state: "READY", module_available: true });
  const settings = render({ state: "READY", module_available: true }, false, [], "settings");
  const tickets = render({ state: "READY", module_available: true }, false, [], "tickets");
  const logs = render({ state: "READY", module_available: true }, false, [], "logs");

  assert.match(dashboard, /data-bot-dashboard-content/);
  assert.doesNotMatch(dashboard, /data-bot-action=/);
  assert.match(settings, /data-bot-status-badge/);
  assert.match(settings, /data-bot-connection-info/);
  assert.match(settings, /data-bot-connection-error/);
  assert.match(settings, /data-bot-connection-details/);
  assert.match(settings, /data-bot-connection-progress/);
  assert.match(tickets, /data-bot-ticket-list/);
  assert.match(logs, /data-bot-logs-content/);
});

test("header bot menampilkan status koneksi dan tab yang sedang dipilih", () => {
  const ready = render({ state: "READY" }, false, [], "dashboard", "", "admin");
  const disconnected = render({ state: "DISCONNECTED" }, false, [], "tickets", "", "admin");

  assert.match(ready, /data-bot-status-badge><span>Terhubung<\/span>/);
  assert.match(ready, /data-bot-tab="dashboard" aria-current="page"/);
  assert.match(disconnected, /data-bot-status-badge><span>Terputus<\/span>/);
  assert.match(disconnected, /data-bot-tab="tickets" aria-current="page"/);
});

test("dashboard menampilkan ringkasan fitur dan grafik operasional", () => {
  const html = renderBotPage({
    state: {
      currentUser: { role: "admin" },
      bot: {
        tab: "dashboard",
        status: { state: "READY" },
        stats: {
          total: 14,
          open: 5,
          byStatus: { BARU: 3, DIKERJAKAN: 2, MENUNGGU: 0, SELESAI: 8, DIBATALKAN: 1 },
          byType: { COMPLAIN: 7, MAINTENANCE: 4, REPORT: 3 },
          byMonth: { "2026-11": 5, "2026-12": 9 },
          byPic: { "Teknisi A": 8, "Teknisi B": 6 },
        },
        tokenPurchaseSummary: {
          count: 6,
          monthAmount: 125_000,
          byMonth: { "2026-11": { count: 2, amount: 80_000 }, "2026-12": { count: 4, amount: 125_000 } },
        },
        tokenBalance: { balance: 3_000_000, updated_at: "2026-12-10T00:00:00Z" },
        schedules: [{ active: true }, { active: false }],
        whatsappGroups: [{ id: "group-1" }, { id: "group-2" }],
        allowedGroupIds: ["group-1"],
      },
    },
    ui,
  });

  assert.match(html, /Ringkasan Fitur Bot/);
  assert.match(html, /Tickets/);
  assert.match(html, /6 transaksi/);
  assert.match(html, /1 aktif/);
  assert.match(html, /1 diizinkan/);
  assert.match(html, /Ticket menurut status/);
  assert.match(html, /Ticket menurut jenis/);
  assert.match(html, /Tren ticket per bulan/);
  assert.match(html, /Pengeluaran token per bulan/);
  assert.match(html, /Top PIC ticket/);
  assert.match(html, /data-bot-chart="ticket-status"/);
  assert.match(html, /data-bot-chart="ticket-type"/);
  assert.match(html, /data-bot-chart="ticket-month"/);
  assert.match(html, /data-bot-chart="token-month"/);
  assert.match(html, /data-bot-chart="ticket-pic"/);
});

test("daftar ticket ringkas dan detail menampilkan isi serta riwayat progress", () => {
  const content = Array(10).fill("AC kamar 203 tidak dingin").join(" ");
  const html = render(
    { state: "READY", module_available: true },
    false,
    [{
      ticket_id: "tkt1220261",
      type: "COMPLAIN",
      status: "DIKERJAKAN",
      content,
      updates: "2026-12-11 16:00:00 — Budi: <teknisi> sedang memeriksa",
      photo_url: "https://example.test/api/files/bot_tickets/record/photo-1.jpg",
      photo_urls: [
        "https://example.test/api/files/bot_tickets/record/photo-1.jpg",
        "https://example.test/api/files/bot_tickets/record/photo-2.jpg",
      ],
      progress_updates: [{
        id: "update-1",
        kind: "progress",
        author: "Budi Santoso",
        created_at: "2026-12-11 16:30:00",
        note: "Filter AC dibersihkan, perlu pemantauan",
        photo_urls: ["https://example.test/api/files/bot_tickets/record/progress-1.jpg"],
      }, {
        id: "completion-1",
        kind: "completion",
        author: "Budi Santoso",
        created_at: "2026-12-11 17:00:00",
        note: "Kompresor diganti",
        photo_urls: ["https://example.test/api/files/bot_tickets/record/completion-1.jpg"],
      }],
    }],
    "tickets",
  );

  assert.match(html, /<details class="panel bot-ticket-card"/);
  assert.ok(html.includes(`${content.slice(0, 117)}...`));
  assert.ok(html.includes(content));
  assert.match(html, /Isi Ticket/);
  assert.match(html, /Riwayat update/);
  assert.match(html, /Riwayat Progress \(2\)/);
  assert.match(html, /Filter AC dibersihkan, perlu pemantauan/);
  assert.match(html, /Dokumentasi update \(1\)/);
  assert.match(html, /src="https:\/\/example\.test\/api\/files\/bot_tickets\/record\/progress-1\.jpg"/);
  assert.match(html, /Penyelesaian ticket/);
  assert.match(html, /Dokumentasi penyelesaian \(1\)/);
  assert.match(html, /src="https:\/\/example\.test\/api\/files\/bot_tickets\/record\/completion-1\.jpg"/);
  assert.match(html, /class="bot-ticket-thumbnail" src="https:\/\/example\.test\/api\/files\/bot_tickets\/record\/photo-1\.jpg"/);
  assert.match(html, /data-bot-ticket-note="tkt1220261"/);
  assert.match(html, /data-bot-ticket-media="tkt1220261"/);
  assert.match(html, /data-bot-ticket-media="tkt1220261" aria-describedby="bot-ticket-media-hint-tkt1220261"/);
  assert.match(html, /id="bot-ticket-media-hint-tkt1220261"/);
  assert.match(html, /video\/quicktime/);
  assert.match(html, /Dokumentasi \(2\)/);
  assert.match(html, /href="https:\/\/example\.test\/api\/files\/bot_tickets\/record\/photo-1\.jpg"/);
  assert.match(html, /href="https:\/\/example\.test\/api\/files\/bot_tickets\/record\/photo-2\.jpg"/);
  assert.match(html, /alt="Dokumentasi 2 ticket tkt1220261"/);
  assert.match(html, /&lt;teknisi&gt; sedang memeriksa/);
});

test("admin dapat memilih satu atau beberapa ticket untuk dihapus dari header", () => {
  const tickets = [
    { ticket_id: "tkt1220261", status: "BARU", type: "COMPLAIN", content: "AC bermasalah" },
    { ticket_id: "tkt1220262", status: "BARU", type: "REPORT", content: "Lampu mati" },
  ];
  const html = render(
    { state: "READY", module_available: true },
    false,
    tickets,
    "tickets",
    "",
    "admin",
    ["tkt1220262"],
  );
  const userHtml = render(
    { state: "READY", module_available: true },
    false,
    tickets,
    "tickets",
  );

  assert.match(html, /data-bot-ticket-select-visible/);
  assert.match(html, /data-bot-ticket-export/);
  assert.match(html, /Generate Laporan Excel/);
  assert.match(html, /data-bot-ticket-delete-selected [^>]*>/);
  assert.match(html, /Hapus terpilih \(1\)/);
  assert.match(html, /data-bot-ticket-select="tkt1220261"/);
  assert.match(html, /data-bot-ticket-select="tkt1220262"[^>]*checked/);
  assert.match(userHtml, /data-bot-ticket="tkt1220261"/);
  assert.doesNotMatch(userHtml, /data-bot-ticket-delete-selected/);
  assert.doesNotMatch(userHtml, /data-bot-ticket-export/);
  assert.doesNotMatch(userHtml, /data-bot-ticket-select=/);
});

test("laporan ticket menyertakan riwayat progress dan seluruh foto", () => {
  const tickets = [{
    ticket_id: "tkt1220261",
    type: "COMPLAIN",
    status: "DIKERJAKAN",
    content: "AC tidak dingin",
    reporter: "Rina",
    created_at: "2026-03-01 09:00",
    photo_urls: ["/photo-1.jpg", "/photo-2.jpg"],
    progress_updates: [
      {
        kind: "progress",
        note: "Pemeriksaan unit",
        author: "Teknisi 1",
        created_at: "2026-03-01 10:00",
        photo_urls: ["/progress-1.jpg", "/progress-2.jpg"],
      },
      {
        kind: "completion",
        note: "Selesai diperbaiki",
        author: "Teknisi 2",
        created_at: "2026-03-01 11:00",
        photo_urls: ["/completion.jpg"],
      },
    ],
  }];
  const rows = botTicketReportRows(tickets);
  const photos = botTicketReportPhotos(tickets);

  assert.equal(rows.length, 2);
  assert.equal(rows[1][0], "tkt1220261");
  assert.equal(
    rows[1][13],
    "Progress (2026-03-01 10:00, Teknisi 1): Pemeriksaan unit | Penyelesaian (2026-03-01 11:00, Teknisi 2): Selesai diperbaiki",
  );
  assert.equal(rows[1][14], "/photo-1.jpg | /photo-2.jpg");
  assert.equal(rows[1][15], "/progress-1.jpg | /progress-2.jpg | /completion.jpg");
  assert.deepEqual(photos.map(({ kind, url }) => [kind, url]), [
    ["Dokumentasi awal", "/photo-1.jpg"],
    ["Dokumentasi awal", "/photo-2.jpg"],
    ["Progress", "/progress-1.jpg"],
    ["Progress", "/progress-2.jpg"],
    ["Penyelesaian", "/completion.jpg"],
  ]);
});

test("pencarian ticket mencocokkan banyak kata pada nama pelapor dan grup", () => {
  const html = render(
    { state: "READY", module_available: true },
    false,
    [
      {
        ticket_id: "tkt1220261",
        status: "BARU",
        type: "COMPLAIN",
        content: "AC tidak dingin",
        reporter: "Dewi Putri",
        reporter_phone: "628123",
        group_name: "WRART Guest Services",
        group_id: "120363@g.us",
        photo_urls: [
          "https://example.test/api/files/bot_tickets/record/photo-1.jpg",
          "https://example.test/api/files/bot_tickets/record/photo-2.jpg",
        ],
      },
      {
        ticket_id: "tkt1220262",
        status: "BARU",
        type: "COMPLAIN",
        content: "Lampu mati",
        reporter: "628456",
        reporter_phone: "628456",
        group_id: "120364@g.us",
      },
    ],
    "tickets",
    "dewi guest",
  );

  assert.match(html, /data-bot-ticket-count data-total="2">1 dari 2 ticket/);
  assert.match(html, /data-bot-ticket-row="tkt1220261"[^>]*style=""/);
  assert.match(html, /data-bot-ticket-row="tkt1220262"[^>]*style="display:none"/);
  assert.match(html, /<dd>Dewi Putri<\/dd>/);
  assert.match(html, /<dd>WRART Guest Services<\/dd>/);
  assert.match(html, /Nama WhatsApp tidak tersedia/);
  assert.match(html, /Nama grup tidak tersedia/);
});

test("inbox ticket menampilkan foto serta nama WhatsApp dan grup", () => {
  const html = renderBotInboxPage({
    state: {
      botInbox: {
        query: "dewi guest",
        tickets: [
          {
            ticket_id: "tkt1220261",
            type: "COMPLAIN",
            status: "BARU",
            content: "AC tidak dingin",
            reporter: "Dewi Putri",
            reporter_phone: "628123",
            group_name: "WRART Guest Services",
            group_id: "120363@g.us",
            photo_urls: [
              "https://example.test/api/files/bot_tickets/record/photo-1.jpg",
              "https://example.test/api/files/bot_tickets/record/photo-2.jpg",
            ],
          },
        ],
      },
    },
    ui,
  });

  assert.match(html, /Dewi Putri/);
  assert.match(html, /WRART Guest Services/);
  assert.match(html, /class="ticket-card-photos"/);
  assert.match(html, /alt="Dokumentasi 2 ticket tkt1220261"/);
  assert.match(html, /src="https:\/\/example\.test\/api\/files\/bot_tickets\/record\/photo-1\.jpg"/);
  assert.match(html, /src="https:\/\/example\.test\/api\/files\/bot_tickets\/record\/photo-2\.jpg"/);
  assert.doesNotMatch(html, /tkt1220262/);
});

test("inbox ticket menampilkan pagination hasil server dan error secara jelas", () => {
  const html = renderBotInboxPage({
    state: { botInbox: {
      tickets: [{ ticket_id: "ticket-51", content: "AC bocor" }],
      pagination: { page: 2, perPage: 50, totalPages: 3, totalItems: 101 },
      stats: { total: 130, byType: { COMPLAIN: 12 } },
    } },
    ui,
  });
  assert.match(html, /51-51 dari 101 ticket/);
  assert.match(html, /Halaman 2 dari 3/);
  assert.match(html, /data-bot-inbox-page="1"/);
  assert.match(html, /data-bot-inbox-page="3"/);
  assert.match(html, /<strong>12<\/strong><span>Komplain/);
  const errorHtml = renderBotInboxPage({ state: { botInbox: { error: "Koneksi gagal" } }, ui });
  assert.match(errorHtml, /Gagal memuat ticket: Koneksi gagal/);
});

test("bagian token publik menampilkan saldo, penggunaan, dan daftar", async () => {
  const { renderTokenPublicSection } = await import("../src/features/tokenPublicPage.js");
  const html = renderTokenPublicSection({
    state: {
      tokenPublic: {
        balance: { balance: 1_500_000, low_balance_threshold: 2_000_000 },
        summary: { count: 2, totalAmount: 120000, monthCount: 1, monthAmount: 20000, byMonth: { "2026-12": { count: 1, amount: 20000 } } },
        purchases: [{ created_at: "2026-12-01T01:00:00Z", room_name: "D107", amount: 20000, purpose: "Listrik", sender: "Budi", photo_url: "/proof.jpg" }],
        pagination: { page: 1, totalPages: 1, totalItems: 1 },
      },
    },
    ui,
  });

  assert.match(html, /Rp1\.500\.000/);
  assert.match(html, /token-balance-hero low/);
  assert.match(html, /D107/);
  assert.match(html, /src="\/proof\.jpg"/);
  for (const label of ["Home", "Jadwal", "Electricity", "Database", "Ticket"]) {
    assert.match(renderPublicNav({ active: "", ui }), new RegExp(`>${label}</button>`));
  }
  assert.doesNotMatch(renderPublicNav({ active: "", ui }), />Token</);
});

test("tab jadwal admin menampilkan form, grup, riwayat, dan kontrol pause", () => {
  const html = renderBotPage({
    state: {
      currentUser: { role: "admin" },
      bot: {
        tab: "schedules",
        status: { state: "READY" },
        schedules: [{
          id: "schedule-1",
          name: "Pemeriksaan AC",
          description: "Bersihkan filter",
          frequency: "MONTHLY",
          group_name: "Engineering",
          next_run_at: "2026-03-15T02:00:00.000Z",
          active: true,
        }],
        scheduleRuns: [{
          schedule_name: "Pemeriksaan AC",
          scheduled_for: "2026-03-15T02:00:00.000Z",
          group_name: "Engineering",
          ticket_id: "tkt0320261",
          status: "CREATED",
        }],
        scheduleGroups: [{ id: "120363@g.us", name: "Engineering" }],
      },
    },
    ui,
  });

  assert.match(html, /data-bot-schedule-form/);
  assert.match(html, /Hari pelaksanaan/);
  assert.match(html, /class="grid grid-cols-1 gap-2" data-bot-schedule-form/);
  assert.match(html, /value="120363@g\.us">Engineering/);
  assert.match(html, /data-bot-schedule-toggle="schedule-1"/);
  assert.match(html, /data-bot-schedule-delete="schedule-1">Hapus Jadwal/);
  assert.match(html, /data-bot-schedule-export/);
  assert.match(html, /tkt0320261/);
  assert.match(html, /Asia\/Makassar/);
});

test("tab grup admin menampilkan allowlist dan tidak tersedia untuk non-admin", () => {
  const adminHtml = renderBotPage({
    state: {
      currentUser: { role: "admin" },
      bot: {
        tab: "groups",
        status: { state: "READY" },
        whatsappGroups: [
          { id: "120363@g.us", name: "Engineering" },
          { id: "120364@g.us", name: "Guest Services" },
        ],
        allowedGroupIds: ["120363@g.us"],
      },
    },
    ui,
  });
  const userHtml = renderBotPage({
    state: {
      currentUser: { role: "user" },
      bot: { tab: "groups", status: { state: "READY" } },
    },
    ui,
  });

  assert.match(adminHtml, /data-bot-groups-form/);
  assert.match(adminHtml, /name="allowed_group_ids" value="120363@g\.us" checked/);
  assert.match(adminHtml, /name="allowed_group_ids" value="120364@g\.us"/);
  assert.match(adminHtml, /Muat Ulang Grup/);
  assert.doesNotMatch(userHtml, /data-bot-tab="groups"/);
  assert.doesNotMatch(userHtml, /data-bot-groups-form/);
});

test("pencarian grup mencocokkan nama dan ID tanpa kehilangan pilihan tersembunyi", () => {
  assert.equal(matchesBotGroupSearch("Enginéering 120363@g.us", "120363 ENGINEERING"), true);
  assert.equal(matchesBotGroupSearch("Engineering 120363@g.us", "tamu"), false);
  const html = renderBotPage({
    state: {
      currentUser: { role: "admin" },
      bot: {
        tab: "groups",
        whatsappGroups: [{ id: "1@g.us", name: "Engineering" }, { id: "2@g.us", name: "Tamu" }],
        allowedGroupIds: ["1@g.us"],
        allowedGroupDraft: ["1@g.us", "2@g.us"],
        groupQuery: "engineering",
      },
    },
    ui,
  });
  assert.match(html, /data-bot-group-search value="engineering"/);
  assert.match(html, /data-bot-group-row hidden>\s*<input type="checkbox" name="allowed_group_ids" value="2@g\.us" checked>/);
  assert.match(html, /name="allowed_group_ids" value="1@g\.us" checked/);
});

test("draft grup yang tidak tersedia tetap dapat dilihat dan dihapus", () => {
  const html = renderBotPage({
    state: { currentUser: { role: "admin" }, bot: {
      tab: "groups",
      whatsappGroups: [{ id: "1@g.us", name: "Engineering" }],
      allowedGroupDraft: ["missing@g.us"],
    } },
    ui,
  });
  assert.match(html, /name="allowed_group_ids" value="missing@g\.us" checked/);
  assert.match(html, /tidak tersedia atau tidak diizinkan/);
});

test("pilihan pengingat checklist hanya menampilkan grup diizinkan dan mempertahankan pilihan tersimpan", () => {
  const html = renderBotPage({
    state: {
      currentUser: { role: "admin" },
      bot: {
        tab: "groups",
        settings: { checklistReminderGroupIds: ["120363@g.us", "old@g.us"] },
        whatsappGroups: [
          { id: "120363@g.us", name: "Engineering" },
          { id: "120364@g.us", name: "Lainnya" },
        ],
        allowedGroupIds: ["120363@g.us"],
      },
    },
    ui,
  });
  assert.match(html, /data-bot-checklist-groups-form/);
  assert.match(html, /name="checklist_group_ids" value="120363@g\.us" checked/);
  assert.doesNotMatch(html, /name="checklist_group_ids" value="120364@g\.us"/);
  assert.match(html, /name="checklist_group_ids" value="old@g\.us" checked/);
  assert.match(html, /tidak tersedia atau tidak diizinkan/);
});

test("tab token menampilkan ringkasan, daftar transaksi, pencarian, dan ekspor hanya untuk admin", () => {
  const adminHtml = renderBotPage({
    state: {
      currentUser: { role: "admin" },
      bot: {
        status: { state: "READY", module_available: true },
        tab: "tokens",
        tokenPurchases: [{
          id: "purchase1",
          room_name: "Kamar 203",
          amount: 20_000,
          purpose: "Isi token AC",
          sender: "Budi",
          sender_phone: "628123",
          group_name: "Engineering",
          photo_url: "/pb/api/files/bot_token_purchases/purchase-1/receipt.jpg",
          created_at: "2026-03-10T02:00:00Z",
        }],
        tokenPurchasePagination: { page: 1, perPage: 10, totalPages: 2, totalItems: 11 },
        tokenPurchaseSummary: { count: 11, totalAmount: 220_000, monthCount: 2, monthAmount: 40_000 },
        tokenPurchaseQuery: "Kamar",
        tokenBalance: { balance: 150_000, updated_at: "2026-03-10T02:00:00Z" },
      },
    },
    ui,
  });
  const userHtml = renderBotPage({
    state: {
      currentUser: { role: "user" },
      bot: { status: { state: "READY" }, tab: "tokens" },
    },
    ui,
  });

  assert.match(adminHtml, /data-bot-tab="tokens"/);
  assert.match(adminHtml, /data-bot-token-purchase-export/);
  assert.match(adminHtml, /data-bot-token-purchase-pdf/);
  assert.match(adminHtml, /data-bot-token-groups-form/);
  assert.match(adminHtml, /Rp220\.000/);
  assert.match(adminHtml, /Rp40\.000/);
  assert.match(adminHtml, /class="metric-card token-balance-card"/);
  assert.match(adminHtml, /Kamar 203/);
  assert.match(adminHtml, /Isi token AC/);
  assert.match(adminHtml, /data-bot-token-balance-topup-form/);
  assert.match(adminHtml, /Saldo di bawah Rp2\.000\.000/);
  assert.match(adminHtml, /name="amount" min="1"/);
  assert.match(adminHtml, /Rp150\.000/);
  assert.match(adminHtml, /Foto bukti Kamar 203/);
  assert.match(adminHtml, /src="\/pb\/api\/files\/bot_token_purchases\/purchase-1\/receipt\.jpg"/);
  assert.match(adminHtml, /data-bot-token-purchase-pagination/);
  assert.match(adminHtml, /data-bot-token-purchase-new/);
  assert.match(adminHtml, /data-bot-token-purchase-edit="purchase1"/);
  assert.match(adminHtml, /value="Kamar"/);
  assert.ok(adminHtml.indexOf("Ringkasan Pengeluaran Token") < adminHtml.indexOf("<h2>Pembelian Token</h2>"));
  assert.ok(adminHtml.indexOf("<h2>Pembelian Token</h2>") < adminHtml.indexOf("Grup Pendataan dan Save"));
  assert.ok(adminHtml.indexOf("<h2>Pembelian Token</h2>") < adminHtml.indexOf("Kirim Rekap Saat Saldo Menipis"));
  assert.doesNotMatch(userHtml, /data-bot-tab="tokens"/);
  assert.doesNotMatch(userHtml, /data-bot-token-purchase-export/);
  assert.doesNotMatch(userHtml, /data-bot-token-purchase-pdf/);
  assert.doesNotMatch(userHtml, /data-bot-token-purchase-new/);
});

test("pilihan grup token hanya memuat grup yang diizinkan dan mempertahankan pilihan", () => {
  const html = renderBotPage({
    state: {
      currentUser: { role: "admin" },
      bot: {
        status: { state: "READY" },
        tab: "tokens",
        settings: { tokenSourceGroupId: "source@g.us", tokenSaveGroupId: "save@g.us" },
        allowedGroupIds: ["source@g.us", "save@g.us"],
        whatsappGroups: [
          { id: "source@g.us", name: "Pendataan" },
          { id: "save@g.us", name: "Save" },
          { id: "other@g.us", name: "Tidak Diizinkan" },
        ],
      },
    },
    ui,
  });
  assert.match(html, /value="source@g\.us" selected>Pendataan/);
  assert.match(html, /value="save@g\.us" selected>Save/);
  assert.doesNotMatch(html, /value="other@g\.us"/);
});

test("form manual token mempertahankan draft dan foto lama saat mengedit", () => {
  const html = renderBotPage({
    state: {
      currentUser: { role: "admin" },
      bot: {
        tab: "tokens",
        tokenPurchaseDraft: {
          id: "purchase1", room_name: "Kamar 203", amount: "20000", admin_fee: "500",
          purpose: "Isi listrik", date: "2026-03-10T10:00", hasPhoto: true,
        },
        tokenPurchaseError: "Transaksi telah berubah.",
      },
    },
    ui,
  });
  assert.match(html, /data-bot-token-purchase-form/);
  assert.match(html, /Edit Transaksi Token/);
  assert.match(html, /value="2026-03-10T10:00"/);
  assert.match(html, /Foto lama tetap disimpan/);
  assert.match(html, /role="alert"[^>]*>Transaksi telah berubah\./);
  assert.match(html, /name="photo" accept="image\/jpeg,image\/png,image\/webp,image\/gif"/);
});

test("tab token menampilkan form saldo awal sebelum saldo diatur", () => {
  const html = renderBotPage({
    state: {
      currentUser: { role: "admin" },
      bot: {
        status: { state: "READY" },
        tab: "tokens",
        tokenBalance: { balance: null, updated_at: "" },
      },
    },
    ui,
  });

  assert.match(html, /data-bot-token-balance-form/);
  assert.match(html, /Saldo awal \(Rp\)/);
  assert.match(html, /placeholder="Contoh: 10000000"/);
  assert.doesNotMatch(html, /data-bot-token-balance-topup-form/);
});

test("admin memilih beberapa kontak untuk pencatatan token tanpa kehilangan kontak yang belum dimuat", () => {
  const html = renderBotPage({
    state: {
      currentUser: { role: "admin" },
      bot: {
        tab: "tokens",
        settings: { allowedTokenSenderIds: ["628111@c.us", "628222@c.us"] },
        contacts: [{ id: "628111@c.us", name: "Admin Satu", number: "628111" }],
        contactsLoaded: true,
      },
    },
    ui,
  });
  assert.match(html, /data-bot-token-senders-form/);
  assert.match(html, /name="token_sender_ids" value="628111@c\.us" checked/);
  assert.match(html, /name="token_sender_ids" value="628222@c\.us" checked/);
  assert.match(html, /kontak belum dimuat atau tidak tersedia/);
});

test("tab token selalu menampilkan top up setelah saldo awal diatur", () => {
  const html = renderBotPage({
    state: {
      currentUser: { role: "admin" },
      bot: {
        status: { state: "READY" },
        tab: "tokens",
        tokenBalance: { balance: 10_000_000, updated_at: "2026-03-10T02:00:00Z" },
      },
    },
    ui,
  });

  assert.match(html, /data-bot-token-balance-topup-form/);
  assert.match(html, /name="amount" min="1"/);
  assert.doesNotMatch(html, /Saldo di bawah Rp2\.000\.000/);
  assert.doesNotMatch(html, /Form top up akan tersedia/);
});

test("tab jadwal dan tombol manajemen tidak ditampilkan untuk non-admin", () => {
  const html = renderBotPage({
    state: {
      currentUser: { role: "user" },
      bot: {
        tab: "schedules",
        status: { state: "READY" },
        schedules: [],
        scheduleRuns: [],
        scheduleGroups: [],
      },
    },
    ui,
  });

  assert.doesNotMatch(html, /data-bot-tab="schedules"/);
  assert.doesNotMatch(html, /data-bot-schedule-form/);
});
