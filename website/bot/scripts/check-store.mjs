/**
 * Pemeriksaan integrasi bot store terhadap PocketBase nyata.
 *
 * Jalankan manual (butuh POCKETBASE_URL + kredensial admin):
 *   node scripts/check-store.mjs
 */
import { BotStore } from "../src/store.js";
import { dispatchCommand, BOT_CONFIG } from "../src/commands.js";

const store = new BotStore();
const ready = await store.init();
console.log("store siap:", ready);

if (!ready) {
  process.exit(1);
}

const ctx = {
  chatId: "120363999@g.us",
  groupId: "120363999@g.us",
  sender: "Pemeriksa Otomatis",
  phone: "628000000000",
  messageId: "check-1",
  timezone: "Asia/Makassar",
};

const { result } = await dispatchCommand(
  ctx,
  "complaint",
  BOT_CONFIG.COMMANDS.complaint,
  "Tiket uji integrasi [tinggi]",
  store,
);
console.log("ticket dibuat:", result.ticketId);

const found = await store.findTicket(result.ticketId);
console.log("ticket ditemukan:", Boolean(found), found?.status, found?.priority);

await store.updateTicket(result.ticketId, { status: "DIBERJAKAN", pic: "Budi Santoso" });
const after = await store.findTicket(result.ticketId);
console.log("ticket diupdate:", after.status, after.pic);

const logs = await store.listLogs(5);
console.log("log tersimpan:", logs.length);

const settings = await store.getSettings();
console.log("settings:", JSON.stringify(settings));

// Bersihkan data uji
await store.pb.collection(store.ticketsCollection).delete(
  (await store.findTicket(result.ticketId)).id,
);
console.log("ticket uji dihapus");

process.exit(0);
