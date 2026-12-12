import assert from "node:assert/strict";
import test from "node:test";

import { sameBotStatus } from "../src/features/botStatus.js";

test("status polling treats equal nested settings as unchanged", () => {
  const previous = {
    state: "SCANNING",
    settings: { enabled: true, prefix: "#" },
  };
  const current = {
    state: "SCANNING",
    settings: { enabled: true, prefix: "#" },
  };

  assert.equal(sameBotStatus(previous, current), true);
});

test("status polling detects changes inside nested settings", () => {
  const previous = {
    state: "SCANNING",
    settings: { enabled: true, prefix: "#" },
  };
  const current = {
    state: "SCANNING",
    settings: { enabled: false, prefix: "#" },
  };

  assert.equal(sameBotStatus(previous, current), false);
});
