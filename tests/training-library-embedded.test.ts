import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Report page embeds the training library only for authorized leaders after check-in controls", () => {
  const app = readFileSync("app/page.tsx", "utf8");
  const start = app.indexOf("const renderCheckinView = () =>");
  const end = app.indexOf("const renderStationView = () =>", start);
  const checkin = app.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(checkin, /\{isCoordinator && <TrainingLibrary key=\{session\.user\.id\} embedded \/>\}/);
  assert.ok(checkin.indexOf("進入今日共用流程") < checkin.indexOf("<TrainingLibrary"));
  assert.doesNotMatch(checkin, /href=["']\/training["']/);
  assert.match(checkin, /onClick=\{openCheckedInTimeline\}/);
  assert.match(checkin, /onClick=\{rehearsal\.enter\}/);
});

test("Two-column summary expands the same full library and the announcement remains inert", () => {
  const component = readFileSync("components/training/TrainingLibrary.tsx", "utf8");
  const route = readFileSync("app/training/page.tsx", "utf8");
  assert.match(component, /if \(!isCoordinator\) return embedded \? null/);
  assert.match(component, /grid grid-cols-2 items-stretch/);
  assert.match(component, /aria-controls="training-library-details" aria-expanded=\{expanded\}/);
  assert.match(component, /hidden=\{embedded && !expanded\}/);
  assert.match(component, /recentTrainingMaterials\(materials\)/);
  assert.match(component, /openFile\(version, "download"\)/);
  assert.match(component, /服事公告（尚未啟用）/);
  assert.match(route, /<TrainingLibrary \/>/);
});
