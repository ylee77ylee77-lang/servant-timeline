import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPeerPresence,
  presenceCutoff,
  presenceLabel,
  PRESENCE_HEARTBEAT_MS,
  PRESENCE_POLL_MS,
  PRESENCE_TIMEOUT_MS,
} from "../lib/communications/presence.ts";

test("presence only reports eligible peers, with no timestamps or unrelated accounts", () => {
  assert.deepEqual(buildPeerPresence(["eligible-online", "eligible-offline", "serving-online", "serving-offline"], ["eligible-online", "serving-online", "unrelated"], ["serving-online", "serving-offline", "unrelated"]), {
    "eligible-online": "online",
    "eligible-offline": "offline",
    "serving-online": "serving",
    "serving-offline": "serving",
  });
  assert.deepEqual(buildPeerPresence([], ["unrelated"], ["unrelated"]), {});
});

test("freshness window allows two heartbeats and polling lag", () => {
  assert.equal(presenceCutoff(Date.parse("2026-12-20T00:00:00Z")), "2026-12-19T23:58:45.000Z");
  assert.ok(PRESENCE_TIMEOUT_MS > 2 * PRESENCE_HEARTBEAT_MS + PRESENCE_POLL_MS);
});

test("unavailable data is not reported as offline", () => {
  assert.equal(presenceLabel("online"), "上線");
  assert.equal(presenceLabel("offline"), "未上線");
  assert.equal(presenceLabel("serving"), "服事中");
  assert.equal(presenceLabel(undefined), "狀態未確認");
});
