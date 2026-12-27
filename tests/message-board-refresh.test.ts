import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BOARD_PAGE_SIZE, BOARD_MAX_PAGE_SIZE, mergeBoardItems, refreshBoardPages } from "../lib/message-board/feed-refresh.ts";

const row = (id: number, body = "original") => ({ id: String(id), body });
test("refresh replaces, updates and deduplicates rather than accumulating overlapping pages", async () => {
  const previous = [row(3), row(2), row(1)];
  const refreshed = await refreshBoardPages(previous.length, async (offset, limit) => {
    assert.equal(offset, 0); assert.equal(limit, BOARD_PAGE_SIZE);
    return { items: [row(4), row(3, "edited"), row(1)], more: false };
  });
  assert.deepEqual(refreshed.items, [row(4), row(3, "edited"), row(1)]);
  assert.deepEqual(mergeBoardItems([row(4), row(3)], [row(3, "edited"), row(2)]), [row(4), row(3, "edited"), row(2)]);
});

test("refresh keeps already loaded pages and respects the RPC size cap", async () => {
  const rows = Array.from({ length: 91 }, (_, index) => row(index));
  const requests: Array<[number, number]> = [];
  const result = await refreshBoardPages(65, async (offset, limit) => {
    requests.push([offset, limit]);
    return { items: rows.slice(offset, offset + limit), more: offset + limit < rows.length };
  });
  assert.deepEqual(requests, [[0, BOARD_MAX_PAGE_SIZE], [50, 15]]);
  assert.equal(result.items.length, 65);
  assert.ok(result.more);
  assert.deepEqual(await refreshBoardPages(65, async () => ({ items: [], more: false })), { items: [], more: false });
});

test("visible-board refresh uses the authenticated API, lifecycle cleanup and unique ids", () => {
  const ui = readFileSync("components/message-board/MessageBoard.tsx", "utf8");
  assert.ok(!ui.includes("同工留言板"));
  assert.ok(ui.includes("document.visibilityState"));
  assert.ok(ui.includes("controller.abort()"));
  assert.ok(ui.includes("refreshBoardPages"));
  assert.ok(ui.includes("mergeBoardItems(previous, data.items)"));
  assert.ok(ui.includes('Authorization: "Bearer " + session.access_token'));
  assert.ok(ui.includes("requestNumber.current"));
});

test("a refreshed thread header reads raw text only for its authenticated author", () => {
  const route = readFileSync("app/api/message-board/route.ts", "utf8");
  assert.ok(route.includes('requireActiveUser(request)'));
  assert.ok(route.includes('root.visibility === "hidden" && root.author_id !== user.userId'));
  assert.ok(route.includes('if (root.author_id === user.userId)'));
  assert.ok(route.includes('.select("original_body,visibility").eq("id", parent).eq("author_id", user.userId)'));
  assert.ok(route.includes('body: root.public_body'));
  assert.ok(route.includes('"Cache-Control": "private, no-store, max-age=0"'));
});
