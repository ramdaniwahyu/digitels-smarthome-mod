import test from "node:test";
import assert from "node:assert/strict";
import { TicketHistoryGate } from "../backend/features/ticketHistoryGate.js";

test("pemulihan menunggu perubahan yang berjalan dan menolak perubahan baru", async () => {
  const calls = [];
  const gate = new TicketHistoryGate(async (_path, options) => {
    if (options?.method === "POST") calls.push("start");
    return { ok: true, job: { status: options?.method === "POST" ? "running" : "idle" } };
  });
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  const write = gate.write(async () => { calls.push("write"); await hold; });
  await new Promise((resolve) => setImmediate(resolve));
  const start = gate.start({});
  await assert.rejects(gate.write(async () => {}), { statusCode: 423 });
  assert.deepEqual(calls, ["write"]);
  release();
  await write;
  await start;
  assert.deepEqual(calls, ["write", "start"]);
});

test("perubahan ditolak jika bot sedang memulihkan atau status tidak tersedia", async () => {
  for (const response of [{ ok: true, job: { status: "running" } }, { ok: false }]) {
    const gate = new TicketHistoryGate(async () => response);
    let changed = false;
    await assert.rejects(gate.write(async () => { changed = true; }), {
      statusCode: response.ok ? 423 : 503,
    });
    assert.equal(changed, false);
  }
});
