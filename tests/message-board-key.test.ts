import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Check-in gives the message board its own account-scoped key alongside training", () => {
  const page = readFileSync("app/page.tsx", "utf8");
  const view = page.slice(page.indexOf("const renderCheckinView ="), page.indexOf("const renderStationView ="));
  assert.equal(view.split("<MessageBoard ").length, 2);
  assert.ok(view.includes('<MessageBoard key={`board:${session.user.id}`} />'));
  assert.ok(!view.includes('<TrainingLibrary key={`board:${session.user.id}`}'));
});
