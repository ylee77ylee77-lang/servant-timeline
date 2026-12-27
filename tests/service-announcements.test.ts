import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { activeAnnouncements, announcementValues, taipeiDate, type ServiceAnnouncement } from "../lib/announcements/service-announcements.ts";

const row = (id: string, x: Partial<ServiceAnnouncement> = {}): ServiceAnnouncement => ({ id, title: id, body: "公告", important:false, archived:false, expires_on:null, created_at:"2026-12-27T00:00:00Z", updated_at:"2026-12-27T00:00:00Z", ...x });
test("Taipei expiry is inclusive; important first; no duplicates or archived notices", () => {
  const today = taipeiDate(new Date("2026-12-26T16:00:00Z"));
  assert.equal(today, "2026-12-27");
  const rows = [row("a"), row("b", { important:true, expires_on:today }), row("c", { expires_on:"2026-12-26" }), row("d",{ archived:true, important:true }), row("a",{title:"更新"})];
  assert.deepEqual(activeAnnouncements(rows,today).map(r=>[r.id,r.title]), [["b","b"],["a","更新"]]);
  assert.equal(activeAnnouncements(rows,"2026-12-28").length,1);
});
test("announcement fields normalize and reject invalid dates or empty/oversized text", () => {
  const draft = {title:" 標題 ",body:" 內容 ",important:true,expires_on:""};
  assert.deepEqual(announcementValues(draft), {title:"標題",body:"內容",important:true,expires_on:null});
  for (const x of [{ title:" " }, { body:"" }, { title:"a".repeat(81) }, {expires_on:"2026-02-30"}, {expires_on:"invalid"}]) assert.throws(()=>announcementValues({...draft,...x}));
});
test("announcements mount one shared role-gated feed for card and header, polling never appends", () => {
  const app = readFileSync("app/page.tsx","utf8");
  const feed = readFileSync("components/announcements/useServiceAnnouncements.ts","utf8");
  assert.equal(app.split("useServiceAnnouncements(isCoordinator, session.user.id)").length,2);
  assert.ok(app.includes("{isCoordinator && <ServiceAnnouncementBanner board={announcementBoard} />}"));
  assert.ok(app.includes("{isCoordinator && <ServiceAnnouncementDialog"));
  assert.ok(feed.includes("controller.abort()"));
  assert.ok(feed.includes("document.visibilityState"));
  assert.ok(feed.includes("rows: (data ?? [])"));
  assert.ok(feed.includes("request.current === id"));
});
