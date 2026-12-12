import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import { BotBackend } from "../backend/features/bot.js";

test("backend meneruskan event WhatsApp sebagai SSE tanpa cache", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(new URL(url).pathname, "/bot/events");
    return new Response('data: {"type":"ready"}\n\n', {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  };

  const bot = new BotBackend({});
  const server = http.createServer((req, res) => bot.streamEvents(res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await new Promise((resolve) => server.close(resolve));
  });

  const result = await new Promise((resolve, reject) => {
    const request = http.get(
      { host: "127.0.0.1", port: server.address().port, path: "/events" },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            statusCode: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    request.on("error", reject);
  });

  assert.equal(result.statusCode, 200);
  assert.match(result.headers["content-type"], /text\/event-stream/);
  assert.match(result.headers["cache-control"], /no-cache/);
  assert.match(result.body, /"type":"ready"/);
});
