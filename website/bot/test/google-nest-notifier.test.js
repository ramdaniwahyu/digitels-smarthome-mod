import test from "node:test";
import assert from "node:assert/strict";

import { formatTicketAnnouncement, GoogleNestNotifier } from "../src/googleNestNotifier.js";

test("formatTicketAnnouncement reads only normalized ticket content", () => {
  const text = formatTicketAnnouncement({
    ticket_id: "tkt1220261",
    type: "COMPLAIN",
    content: "AC kamar 203\n  tidak dingin",
  });

  assert.equal(text, "AC kamar 203 tidak dingin");
  assert.throws(() => formatTicketAnnouncement({ ticket_id: "tkt1220261", content: " " }), /Isi ticket wajib/);
});

test("formatTicketAnnouncement limits speech to 200 characters without splitting emoji", () => {
  const text = formatTicketAnnouncement({
    ticket_id: "tkt1220261",
    type: "REPORT",
    content: "😀".repeat(300),
  });

  assert.ok(text.length <= 200);
  assert.match(text, /\.\.\.$/);
  assert.doesNotMatch(text, /[\uD800-\uDBFF]$/);
});

test("GoogleNestNotifier targets the configured IP and Indonesian TTS", async () => {
  const calls = [];
  const notifier = {
    ip(address, language) {
      calls.push({ address, language });
      return this;
    },
    async notify(text) {
      calls.push({ text });
    },
  };
  const speaker = new GoogleNestNotifier({
    ip: "192.168.1.40",
    notifierLoader: () => notifier,
    logger: { error() {} },
  });

  const result = await speaker.announce({
    ticket_id: "tkt1220261",
    type: "MAINTENANCE",
    content: "Filter AC perlu dibersihkan",
  });

  assert.equal(result, true);
  assert.deepEqual(calls[0], { address: "192.168.1.40", language: "id" });
  assert.match(calls[1].text, /Filter AC perlu dibersihkan/);
});

test("GoogleNestNotifier skips cleanly when no Nest IP is configured", async () => {
  let loaded = false;
  const speaker = new GoogleNestNotifier({
    ip: "",
    notifierLoader() {
      loaded = true;
      throw new Error("not expected");
    },
  });

  assert.equal(await speaker.announce({ ticket_id: "tkt1220261" }), false);
  assert.equal(loaded, false);
});

test("GoogleNestNotifier can update its selected IPv4 address at runtime", async () => {
  const calls = [];
  const speaker = new GoogleNestNotifier({
    ip: "",
    notifierLoader: () => ({
      ip(address) {
        calls.push(address);
        return this;
      },
      async notify() {},
    }),
  });

  speaker.setIp("192.168.1.55");
  await speaker.announce({ ticket_id: "tkt1220261", content: "Tes" });
  assert.deepEqual(calls, ["192.168.1.55"]);
  assert.throws(() => speaker.setIp("not-an-ip"), /IPv4 yang valid/);
});
