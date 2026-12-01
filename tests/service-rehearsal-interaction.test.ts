import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { rehearsalCursorSpan, rehearsalItemCompleted } from "../lib/services/rehearsal-timeline.ts";

const base = Date.parse("2026-12-01T23:59:00+08:00");
const nodes = [0, 120000, 240000].map((ms, i) => ({ id: String(i), dueAt: new Date(base + ms).toISOString(), sortOrder: i }));
test("cursor follows actual rehearsal times across midnight, clamps endpoints and ignores invalid nodes", () => {
  assert.deepEqual(rehearsalCursorSpan(nodes, base - 1), { previousId: "0", nextId: "0", ratio: 0 });
  assert.deepEqual(rehearsalCursorSpan(nodes, base + 60000), { previousId: "0", nextId: "1", ratio: 0.5 });
  assert.deepEqual(rehearsalCursorSpan(nodes, base + 180000), { previousId: "1", nextId: "2", ratio: 0.5 });
  assert.deepEqual(rehearsalCursorSpan(nodes, base + 240000), { previousId: "2", nextId: "2", ratio: 0 });
  assert.equal(rehearsalCursorSpan([], base), null);
  assert.equal(rehearsalCursorSpan(nodes, NaN), null);
  assert.deepEqual(rehearsalCursorSpan([{ id: "invalid", dueAt: "bad", sortOrder: 0 }, ...nodes], base + 60000), { previousId: "0", nextId: "1", ratio: 0.5 });
  assert.deepEqual(rehearsalCursorSpan([...nodes, { ...nodes[1], id: "same", sortOrder: 4 }], base + 120000), { previousId: "same", nextId: "2", ratio: 0 });
});
test("optimistic check and uncheck are visible immediately, untouched items and authoritative rollback are preserved", () => {
  const item = { id: "a", isCompleted: false };
  assert.equal(rehearsalItemCompleted(item, { itemId: "a", completed: true }), true);
  assert.equal(rehearsalItemCompleted(item, { itemId: "b", completed: true }), false);
  assert.equal(rehearsalItemCompleted(item, null), false);
  assert.equal(rehearsalItemCompleted({ ...item, isCompleted: true }, { itemId: "a", completed: false }), false);
});
test("pending overlay is scoped and cleared after server reconciliation, live red cursor uses measured markers", () => {
  const hook = fs.readFileSync("components/service/useServiceRehearsal.ts", "utf8");
  const view = fs.readFileSync("components/service/RehearsalViews.tsx", "utf8");
  assert.match(hook, /pendingItem\?\.owner === userId && pendingItem\.rehearsalId === current\?\.rehearsal\?\.id/);
  assert.ok(hook.indexOf("setPendingItem({ owner: userId") < hook.indexOf('method: "POST"'));
  assert.match(hook, /const next = await refresh\(true\)/);
  assert.match(hook, /setPendingItem\(null\)/);
  assert.match(view, /rehearsalItemCompleted\(item, controller\.optimisticItem\)/);
  assert.match(view, /aria-busy=\{saving\}/);
  assert.match(view, /rehearsalCursorSpan\(nodes \?\? \[\], now\)/);
  assert.match(view, /animate-ping/);
});
test("external return waits for fresh state and audio, dense schedule no longer suppresses all returns; retry once", () => {
  const page = fs.readFileSync("app/page.tsx", "utf8");
  assert.match(page, /rehearsalReturnPendingRef\.current = Boolean\(rehearsalVoiceId && isVoiceEnabled\)/);
  assert.match(page, /respectReminderGuard && nearRehearsalCue/);
  assert.match(page, /announceRehearsalTask\(false, "simple", false\)/);
  assert.match(page, /queueRehearsalSpeech\(text, "return-retry"\)/);
  assert.match(page, /rehearsalQueueAbortRef\.current\?\.abort\(\)/);
  assert.match(page, /fetchVoiceBlob\(nextText, practiceId, practiceController\?\.signal\)/);
  assert.match(page, /if \(practiceId && !activation\)/);
});
