import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { selectFormalReminderNodes } from "../lib/voice/formal-reminder-nodes.ts";
import { selectReturnCueTask } from "../lib/voice/return-cue.ts";
import { getCustomReminderText } from "../lib/voice/reminder-overrides.ts";

const sharedNodes = [
  { id: "one", service_type: "主一堂", time: "09:30", voice_now_simple: "第一堂提醒" },
  { id: "two", service_type: "主二堂", time: "11:00", voice_now_simple: "第二堂提醒" },
  { id: "three", service_type: "主二堂", time: "11:15", voice_now_simple: "下一項提醒" },
];
const scope = {
  coordinator: true, checkedIn: true, currentService: "主二堂",
  checkedInService: "主二堂", sharedNodes, existingNodes: [],
};

test("a checked-in coordinator receives their common timeline even without scoped direct table rows", () => {
  const nodes = selectFormalReminderNodes(scope);
  assert.deepEqual(nodes.map(node => node.id), ["two", "three"]);
  assert.equal(getCustomReminderText(nodes[0], "now", "simple"), "第二堂提醒");
  assert.equal(selectReturnCueTask(nodes, new Date(2026, 11, 20, 11, 1))?.task.id, "two");
});

test("unverified and mismatched service scopes never select coordinator reminder tasks", () => {
  assert.deepEqual(selectFormalReminderNodes({ ...scope, checkedIn: false }), []);
  assert.deepEqual(selectFormalReminderNodes({ ...scope, checkedInService: "" }), []);
  assert.deepEqual(selectFormalReminderNodes({ ...scope, currentService: "主一堂" }), []);
});

test("admin and volunteer retain their original scoped data source", () => {
  assert.equal(selectFormalReminderNodes({ ...scope, coordinator: false, existingNodes: sharedNodes }), sharedNodes);
});

test("formal scheduler, activation, return and local vibration share the same checked-in nodes", () => {
  const source = fs.readFileSync("app/page.tsx", "utf8");
  assert.match(source, /checkedIn: checkinStatus !== "not_checked_in" && Boolean\(checkInId\)/);
  assert.match(source, /const currentServiceNodes = scopedFormalReminderNodes\.filter\(isNodeForCurrentPerson\)/);
  assert.match(source, /getActiveNodeIdByTime\(scopedFormalReminderNodes\)/);
  assert.match(source, /mayAnnounceTasks \? selectReturnCueTask\(scopedFormalReminderNodes, now\)/);
  assert.match(source, /if \(isLoading \|\| formalReminderNodesLoading\) return;/);
  assert.match(source, /const selected = selectReturnCueTask\(scopedFormalReminderNodes, now\)/);
  assert.match(source, /const shouldLoadCoordinatorTimeline = isCoordinatorTimelinePreview\s*&& \(activeTab === "timeline" \|\| \(checkinStatus !== "not_checked_in" && Boolean\(checkInId\)\)\)/);
});

test("shared timeline includes all six authored reminder variants without widening roles or writes", () => {
  const source = fs.readFileSync("app/api/coordinator-timelines/route.ts", "utf8");
  assert.match(source, /await requireCoordinator\(request\)/);
  assert.match(source, /\.is\("service_id", null\)/);
  for (const timing of ["pre5", "now"]) {
    for (const level of ["simple", "standard", "detailed"]) {
      assert.ok(source.includes("voice_" + timing + "_" + level));
    }
  }
  assert.doesNotMatch(source, /export async function (POST|PATCH|PUT|DELETE)/);
});

test("cold formal coordinator activation separates the fixed greeting from authorized task synthesis", () => {
  const source = fs.readFileSync("app/page.tsx", "utf8");
  const queue = source.slice(source.indexOf("const processVoiceQueue ="), source.indexOf("const processVoiceQueueRef ="));
  assert.match(queue, /activationTask !== null && !cachedStartup\?\.size && !practiceId && isCoordinatorTimelinePreview/);
  assert.match(queue, /cachedStartup = await fetchVoiceStartupBlob\(key, queueController.signal\)/);
  assert.match(queue, /loadTask: text => fetchVoiceBlob\(text, practiceId, queueController.signal\)/);
  assert.match(queue, /err\?\.reason === "active_check_in_required"/);
  assert.match(source, /isVoiceEnabled && voiceAssistantMessage/);
});

test("optional local storage failures do not block formal voice network fetch or playback", () => {
  const source = fs.readFileSync("app/page.tsx", "utf8");
  const fetchVoice = source.slice(source.indexOf("const fetchVoiceBlob ="), source.indexOf("const getVoiceHtmlAudio ="));
  assert.match(fetchVoice, /try \{\s*cache = await caches.open/);
  assert.match(fetchVoice, /catch \{ \/\* Optional local persistence/);
  assert.match(fetchVoice, /error.reason = errorPayload\?\.reason/);
  assert.match(fetchVoice, /void cache.put\(cacheUrl,[\s\S]*?\.catch\(\(\) => \{\}\);/);
});
