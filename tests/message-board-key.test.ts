import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
test("only admin can mount the account-scoped message board and access either API method", () => {
  const page = readFileSync("app/page.tsx", "utf8");
  const view = page.slice(page.indexOf("const renderCheckinView ="), page.indexOf("const renderStationView ="));
  assert.equal(view.split("<MessageBoard ").length,2);
  assert.ok(view.includes('{isAdmin && <MessageBoard key={`board:${session.user.id}`} />}'));
  assert.ok(!view.includes('<TrainingLibrary key={`board:${session.user.id}`}'));
  const route = readFileSync("app/api/message-board/route.ts","utf8");
  assert.equal(route.split('if (!user.roles.includes("admin")) return dbError("board_forbidden");').length,3);
  assert.doesNotMatch(route,/analyzeSemantic|semanticConfig/);
});
