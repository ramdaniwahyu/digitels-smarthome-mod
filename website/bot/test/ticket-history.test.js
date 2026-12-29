import test from "node:test";
import assert from "node:assert/strict";
import { planTicketHistory, ticketHistoryRange } from "../src/ticketHistory.js";
import { TicketHistoryJob } from "../src/ticketHistoryJob.js";

const date = (value) => Date.parse(value) / 1000;
const message = (id, body, timestamp, fromMe = false) => ({
  id: { _serialized: id }, body, timestamp: date(timestamp), fromMe, author: "123@c.us",
});
const source = message("a", "#ticket AC leaking", "2026-12-22T09:42:00Z");
const reply = message("b", "tkt122026529", "2026-12-22T09:43:00Z", true);
const done = message("c", "#done tkt122026529 sudah diperbaiki", "2026-12-22T10:00:00Z");

function plan(options = {}) {
  return planTicketHistory({
    from: "2026-12-20",
    to: "2026-12-22",
    sources: [{ id: "group@g.us", name: "Group", messages: [
      { message: source }, { message: reply, quoted: { id: "a" } },
    ] }],
    reportMessages: [done],
    tickets: [],
    ...options,
  });
}

test("rentang memakai batas hari WITA dan menolak tanggal tidak valid", () => {
  assert.deepEqual(ticketHistoryRange("2026-12-20", "2026-12-22"), {
    start: Date.parse("2026-12-19T16:00:00Z"),
    end: Date.parse("2026-12-22T16:00:00Z"),
  });
  assert.throws(() => ticketHistoryRange("2026-02-30", "2026-03-01"));
  assert.throws(() => ticketHistoryRange("2026-12-22", "2026-12-20"));
});

test("mencocokkan balasan yang mengutip pesan dan laporan done", () => {
  const result = plan();
  assert.equal(result.issues.length, 0);
  assert.equal(result.entries[0].ticket_id, "tkt122026529");
  assert.equal(result.entries[0].created_at, "2026-12-22 17:42:00");
  assert.equal(result.entries[0].done.note, "sudah diperbaiki");
});

test("pesan tanpa balasan atau balasan dari grup lain tidak menghasilkan tiket", () => {
  const result = plan({ sources: [
    { id: "one@g.us", name: "One", messages: [{ message: source }] },
    { id: "two@g.us", name: "Two", messages: [{ message: reply, quoted: { id: "a" } }] },
  ] });
  assert.equal(result.entries.length, 0);
  assert.ok(result.issues.some((issue) => issue.kind === "missing_reply"));
});

test("balasan sembarang dan balasan sebelum pesan bukan bukti nomor ticket", () => {
  for (const badReply of [
    message("bad1", "Cek tkt122026529", "2026-12-22T09:43:00Z", true),
    message("bad2", "tkt122026529", "2026-12-22T09:41:00Z", true),
  ]) {
    const result = plan({ sources: [{ id: "one@g.us", name: "One", messages: [
      { message: source }, { message: badReply, quoted: { id: "a" } },
    ] }] });
    assert.equal(result.entries.length, 0);
    assert.ok(result.issues.some((issue) => issue.kind === "missing_reply"));
  }
});

test("hanya bukti lampiran tiket yang dikutip bot yang dipasangkan", () => {
  const photo = { id: { _serialized: "photo" }, hasMedia: true };
  const photoReply = message("photo-reply", "✅ Foto berhasil disimpan ke ticket tkt122026529.", "2026-12-22T09:44:00Z", true);
  const progressReply = message("progress-reply", "✅ Foto berhasil disimpan ke laporan progress ticket tkt122026529.", "2026-12-22T09:45:00Z", true);
  const result = plan({ sources: [{ id: "group@g.us", name: "Group", messages: [
    { message: source }, { message: reply, quoted: { id: "a" } },
    { message: photoReply, quoted: { id: "photo", message: photo } },
    { message: progressReply, quoted: { id: "progress", message: { ...photo } } },
  ] }] });
  assert.deepEqual(result.entries[0].acknowledged_media, [photo]);
});

test("ID tiket yang sudah dipakai pesan lain dilaporkan sebagai konflik", () => {
  const result = plan({ tickets: [{ ticket_id: "tkt122026529", message_id: "other" }] });
  assert.equal(result.entries.length, 0);
  assert.ok(result.issues.some((issue) => issue.kind === "ticket_conflict"));
});

test("dua pesan done untuk satu ID tidak diterapkan secara spekulatif", () => {
  const second = message("d", "#done tkt122026529 selesai lagi", "2026-12-22T11:00:00Z");
  const result = plan({ reportMessages: [done, second] });
  assert.equal(result.entries.length, 0);
  assert.ok(result.issues.some((issue) => issue.kind === "multiple_done"));
});

function jobFixture({ incomplete = false, records = [], failList = false, now = "2026-12-23T00:00:00Z" } = {}) {
  const ids = ["one@g.us", "two@g.us", "three@g.us", "report@g.us"];
  const old = message("old", "pesan lama", "2026-12-19T15:00:00Z");
  const quotedReply = { ...reply, hasQuotedMsg: true, getQuotedMessage: async () => source };
  const lists = [[old, source, quotedReply], [old], [old], [old, done]];
  if (incomplete) lists[1] = [source];
  const groups = ids.map((id) => ({ id, name: id }));
  const actions = [];
  const whatsapp = {
    state: "READY",
    client: {
      async getChatById(id) {
        return { isGroup: true, id: { _serialized: id }, fetchMessages: async () => lists[ids.indexOf(id)] };
      },
    },
    async pauseForTicketHistory() { actions.push("pause"); },
    resumeAfterTicketHistory() { actions.push("resume"); },
    async listGroups() { return groups; },
    async resolveSender() { return { name: "Pengirim", phone: "123" }; },
  };
  const store = {
    async listTicketsStrict() {
      if (failList) throw new Error("PocketBase gagal");
      return records;
    },
    async getSettings() { return { prefix: "#" }; },
    async createTicket(ticket) { actions.push({ create: ticket }); return ticket; },
    async completeTicket(ticketId, input) { actions.push({ complete: ticketId, input }); return { ticket_id: ticketId }; },
  };
  const job = new TicketHistoryJob({ whatsapp, store, now: () => Date.parse(now) });
  const input = {
    from: "2026-12-20", to: "2026-12-22",
    source_group_ids: ids.slice(0, 3), report_group_id: ids[3],
  };
  return { job, input, actions };
}

async function finishJob(job) {
  for (let i = 0; i < 100 && job.state.status === "running"; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.notEqual(job.state.status, "running");
}

test("job memulihkan nomor dan done dengan waktu asli tanpa mengirim pesan", async () => {
  const { job, input, actions } = jobFixture();
  job.start(input);
  assert.throws(() => job.start(input), /sedang berlangsung/);
  await finishJob(job);
  assert.equal(job.state.status, "completed");
  assert.equal(actions[0], "pause");
  assert.equal(actions.at(-1), "resume");
  const created = actions.find((action) => action.create)?.create;
  assert.equal(created.ticket_id, "tkt122026529");
  assert.equal(created.created_at, "2026-12-22 17:42:00");
  const completed = actions.find((action) => action.complete);
  assert.equal(completed.input.created_at, "2026-12-22 18:00:00");
  assert.equal(completed.input.group_id, "report@g.us");
  assert.equal(job.state.results[0].action, "created_done");
});

test("riwayat tidak mencapai awal rentang membatalkan pemulihan", async () => {
  const { job, input, actions } = jobFixture({ incomplete: true });
  job.start(input);
  await finishJob(job);
  assert.equal(job.state.status, "failed");
  assert.match(job.state.error, /belum mencapai/);
  assert.equal(actions.some((action) => action.create), false);
  assert.equal(actions.at(-1), "resume");
});

test("kegagalan PocketBase tidak dianggap daftar tiket kosong", async () => {
  const { job, input, actions } = jobFixture({ failList: true });
  job.start(input);
  await finishJob(job);
  assert.equal(job.state.status, "failed");
  assert.match(job.state.error, /PocketBase gagal/);
  assert.equal(actions.some((action) => action.create), false);
  assert.equal(actions.at(-1), "resume");
});

test("status lebih baru tidak ditimpa done lama", async () => {
  const { job, input, actions } = jobFixture({ records: [{
    ticket_id: "tkt122026529", message_id: "a", status: "DIKERJAKAN",
    updated_at: "2026-12-22 19:00:00",
  }] });
  job.start(input);
  await finishJob(job);
  assert.equal(job.state.status, "completed");
  assert.equal(job.state.results[0].action, "unchanged");
  assert.equal(actions.some((action) => action.complete), false);
});

test("pesan setelah pekerjaan dimulai diserahkan ke pemrosesan langsung, bukan diputar ulang", async () => {
  const { job, input, actions } = jobFixture({ now: "2026-12-22T09:55:00Z" });
  job.start(input);
  await finishJob(job);
  assert.equal(job.state.results[0].action, "created");
  assert.equal(actions.some((action) => action.complete), false);
});

test("pengulangan tidak menggandakan ticket yang sudah selesai", async () => {
  const { job, input, actions } = jobFixture({ records: [{
    ticket_id: "tkt122026529", message_id: "a", status: "SELESAI",
    updated_at: "2026-12-22 18:00:00",
  }] });
  job.start(input);
  await finishJob(job);
  assert.equal(job.state.results[0].action, "unchanged");
  assert.equal(actions.some((action) => action.create || action.complete), false);
});

test("laporan selesai yang sudah tercatat tidak ditambahkan ulang", async () => {
  const { job, input, actions } = jobFixture({ records: [{
    ticket_id: "tkt122026529", message_id: "a", status: "BARU",
    updated_at: "2026-12-22 17:42:00", progress_updates: [{ message_id: "c", created_at: "2026-12-22 18:00:00" }],
  }] });
  job.start(input);
  await finishJob(job);
  assert.equal(job.state.results[0].action, "unchanged");
  assert.equal(actions.some((action) => action.complete), false);
});

test("foto pada pesan ticket ikut dipulihkan", async () => {
  const { job, input, actions } = jobFixture();
  const data = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  source.hasMedia = true;
  source.type = "image";
  source.downloadMedia = async () => ({ mimetype: "image/png", data: data.toString("base64") });
  try {
    job.start(input);
    await finishJob(job);
    assert.deepEqual(actions.find((action) => action.create).create.photos[0].data, data);
  } finally {
    delete source.hasMedia;
    delete source.type;
    delete source.downloadMedia;
  }
});

test("lampiran yang tidak tersedia dilaporkan tanpa membuat tiket", async () => {
  const { job, input, actions } = jobFixture();
  const original = source.hasMedia;
  source.hasMedia = true;
  source.type = "image";
  source.downloadMedia = async () => null;
  try {
    job.start(input);
    await finishJob(job);
    assert.equal(job.state.results[0].action, "needs_review");
    assert.equal(actions.some((action) => action.create), false);
  } finally {
    source.hasMedia = original;
    delete source.type;
    delete source.downloadMedia;
  }
});

test("metadata lampiran tanpa data media tidak diabaikan diam-diam", async () => {
  const { job, input, actions } = jobFixture();
  source.type = "image";
  source.hasMedia = false;
  try {
    job.start(input);
    await finishJob(job);
    assert.equal(job.state.results[0].action, "needs_review");
    assert.match(job.state.results[0].detail, /medianya tidak tersedia/);
    assert.equal(actions.some((action) => action.create), false);
  } finally {
    delete source.type;
    delete source.hasMedia;
  }
});
