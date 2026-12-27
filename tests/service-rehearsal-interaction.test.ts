import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { rehearsalCursorSpan, rehearsalItemCompleted, reconcileRehearsalItems } from "../lib/services/rehearsal-timeline.ts";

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
test("independent item writes stay scoped and reconcile only acknowledged entries; live red cursor remains", () => {
  const hook = fs.readFileSync("components/service/useServiceRehearsal.ts", "utf8");
  const view = fs.readFileSync("components/service/RehearsalViews.tsx", "utf8");
  assert.match(hook, /item\.owner === userId && item\.rehearsalId === current\?\.rehearsal\?\.id/);
  assert.ok(hook.indexOf("itemWrites.current.set(action.itemId, item)") < hook.indexOf('method: "POST"'));
  assert.match(hook, /itemWrites\.current\.get\(action\.itemId\)\?\.saving/);
  assert.match(hook, /filter\(item => !item\.saving\)/);
  assert.match(hook, /reconcileRehearsalItems\(itemWrites\.current, acknowledged,/);
  assert.match(hook, /completed: body\.completed, saving: false/);
  assert.match(hook, /item\.controller\.abort\(\)/);
  assert.match(hook, /await refresh\(Boolean\(failure\)\)/);
  assert.match(view, /rehearsalItemCompleted\(item, optimistic\)/);
  assert.match(view, /checked=\{checked\} disabled=\{saving\}/);
  assert.doesNotMatch(view, /checked=\{checked\} disabled=\{controller\.pending\}/);
  assert.match(view, /aria-busy=\{saving\}/);
  assert.match(view, /rehearsalCursorSpan\(nodes \?\? \[\], now\)/);
  assert.match(view, /animate-ping/);
});
test("external return waits for fresh state, speaks directly without a chime, and retries once", () => {
  const page = fs.readFileSync("app/page.tsx", "utf8");
  assert.match(page, /rehearsalReturnPendingRef\.current = Boolean\(rehearsalVoiceId && isVoiceEnabled\)/);
  assert.match(page, /trigger === "first-entry" && nearRehearsalCue/);
  assert.match(page, /announceRehearsalTask\("foreground", "simple"\)/);
  assert.match(page, /announceRehearsalTask\("activation", personalSettings\.voiceDetailLevel\)/);
  assert.match(page, /queueRehearsalSpeech\(text, trigger === "activation" \? "activation" : "return"\)/);
  assert.match(page, /else if \(returnCueQueuedTextRef\.current && shouldSupersedeQueuedVoiceCue\(returnCueKindRef\.current\)\)/);
  assert.match(page, /queueRehearsalSpeech\(text, "return-retry"\)/);
  assert.match(page, /voiceQueueAbortRef\.current\?\.abort\(\)/);
  assert.match(page, /fetchVoiceBlob\(nextText, practiceId, queueController\.signal\)/);
  assert.match(page, /if \(practiceId && activationTask === null && !isReturnCue\) \{\s*await playSoftDing\(\);\s*await queueWait\(360\);/);
  const start = page.indexOf("  // Use absolute snapshot timestamps, not the weekday or HH:mm of a formal");
  const end = page.indexOf("  const announceVoiceActivation = () => {", start);
  assert.ok(start >= 0 && end > start);
  const schedule = page.slice(start, end);
  assert.match(schedule, /document\.visibilityState !== "visible" \|\| rehearsal\.checking\) return/);
  assert.match(schedule, /if \(due\.length\) \{\s*rehearsalReturnPendingRef\.current = false;/);
  assert.match(schedule, /else if \(!voiceProcessingRef\.current && !voiceQueueRef\.current\.length\) \{\s*rehearsalReturnPendingRef\.current = false;\s*announceRehearsalTask\("foreground", "simple"\)/);
  assert.doesNotMatch(schedule, /voiceAudioContextRef\.current\.state/);
  // Formal reminders keep the original path and delay.
  assert.match(page, /if \(!practiceId && activationTask === null\) \{\s*await playSoftDing\(\);\s*await queueWait\(360\);/);
});

test("both modes use one activation playback path while rehearsal tasks retain their request scope", () => {
  const page = fs.readFileSync("app/page.tsx", "utf8");
  const prefetchStart = page.indexOf("  const getVoiceStartupCacheKey = () =>");
  const prefetchEnd = page.indexOf("  const playVoiceStartupConfirmation = async () =>", prefetchStart);
  assert.ok(prefetchStart >= 0 && prefetchEnd > prefetchStart);
  const prefetch = page.slice(prefetchStart, prefetchEnd);
  assert.match(prefetch, /!personalSettingsLoaded \|\| !session\.access_token/);
  assert.match(prefetch, /!\(isAdmin \|\| isCoordinator \|\| checkinStatus !== "not_checked_in"\)/);
  assert.match(prefetch, /!isAdmin && !isCoordinator && \(!isServiceType\(currentService\) \|\| isCurrentServiceVoiceClosed\(\)\)/);
  assert.match(prefetch, /startupTest: true/);
  assert.doesNotMatch(prefetch, /text: VOICE_STARTUP_CONFIRMATION|rehearsalId:/);
  const queue = page.slice(page.indexOf("const processVoiceQueue ="), page.indexOf("const processVoiceQueueRef ="));
  assert.match(queue, /const key = getVoiceStartupCacheKey\(\);\s*let cachedStartup = activationTask !== null && voiceStartupCachedClipRef\.current\?\.key === key/);
  assert.match(page, /const activationTask = isReturnCue \? splitVoiceActivation\(nextText\) : null/);
  assert.match(page, /await playPreloadedVoiceActivation\(\{/);
  assert.match(page, /loadTask: text => fetchVoiceBlob\(text, practiceId, queueController\.signal\)/);
  assert.match(page, /taskStillWanted: \(\) => returnCueQueuedTextRef\.current === nextText/);
  assert.match(page, /const blob = await fetchVoiceBlob\(nextText, practiceId, queueController\.signal\)/);
});

test("overlapping acknowledgements preserve later clicks, and scope loss aborts pending writes", () => {
  const make = (id: string, completed: boolean, saving: boolean, rehearsalId = "r1") =>
    ({ owner: "lead", rehearsalId, itemId: id, completed, saving, controller: new AbortController() });
  const a = make("a", true, false);
  const b = make("b", true, true);
  const writes = new Map([["a", a], ["b", b]]);
  const acknowledged = [...writes.values()].filter(item => !item.saving);
  const newerA = make("a", false, true);
  const ackB = { ...b, saving: false };
  writes.set("a", newerA);
  writes.set("b", ackB);
  reconcileRehearsalItems(writes, acknowledged, "r1", "lead");
  assert.equal(writes.get("a"), newerA);
  assert.equal(writes.get("b"), ackB);
  reconcileRehearsalItems(writes, [ackB], "r1", "lead");
  assert.equal(writes.size, 1);
  assert.equal(writes.get("a")?.completed, false);
  reconcileRehearsalItems(writes, [], "r2", "lead");
  assert.equal(newerA.controller.signal.aborted, true);
  assert.equal(writes.size, 0);
});
