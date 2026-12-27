import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { activeAnnouncements, announcementValues, announcementCarouselFrame, taipeiDate, type ServiceAnnouncement } from "../lib/announcements/service-announcements.ts";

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
  assert.ok(app.includes("{isAdmin && <ServiceAnnouncementDialog"));
  assert.ok(app.includes("announcementCard={isAdmin ? <ServiceAnnouncementCard"));
  assert.ok(app.includes('activeTab !== "checkin" || rehearsalMode || !!fetchError'));
  assert.doesNotMatch(app.slice(app.indexOf("const renderCheckinView"),app.indexOf("const renderStationView")), />報到<\/h2>/);
  assert.ok(feed.includes("controller.abort()"));
  assert.ok(feed.includes("document.visibilityState"));
  assert.ok(feed.includes("rows: (data ?? [])"));
  assert.ok(feed.includes("request.current === id"));
});

test("announcement carousel advances upward in order and loops from last to first", () => {
  assert.equal(announcementCarouselFrame(0, 0), null);
  assert.deepEqual(announcementCarouselFrame(1, 4), {current:0,previous:null});
  assert.deepEqual([0,1,2,3,4,5,6].map(step=>announcementCarouselFrame(3,step)), [
    {current:0,previous:null},{current:1,previous:0},{current:2,previous:1},
    {current:0,previous:2},{current:1,previous:0},{current:2,previous:1},{current:0,previous:2}
  ]);
  assert.deepEqual(announcementCarouselFrame(2, 3), {current:1,previous:0});
});
test("the banner keeps fixed controls and animates the two title rows upward, with reduced-motion support", () => {
  const source = readFileSync("components/announcements/ServiceAnnouncements.tsx","utf8");
  const css = readFileSync("components/announcements/ServiceAnnouncementBanner.module.css","utf8");
  assert.ok(source.includes("key={index}"));
  assert.ok(source.includes("frame.previous !== null"));
  assert.ok(source.includes("count < 2 || reading || keyboardFocused"));
  assert.ok(source.includes("i === frame.current"));
  assert.ok(source.includes("setReadId(item.id)"));
  assert.ok(source.includes("board.important.map"));
  assert.doesNotMatch(source.slice(source.indexOf("export function ServiceAnnouncementBanner"),source.indexOf("export function ServiceAnnouncementDialog")), /暫停輪播|繼續輪播|>重要公告<|onClick=\{board\.open\}/);
  assert.ok(source.includes("if (!isAdmin) return null"));
  assert.ok(source.includes("onClick={() => selectNotice(item.id)}"));
  assert.ok(source.includes('document.visibilityState === "visible"'));
  assert.ok(source.includes("line-clamp-2"));
  const banner = source.slice(source.indexOf("export function ServiceAnnouncementBanner"),source.indexOf("export function ServiceAnnouncementDialog"));
  assert.ok(banner.includes("border-[#F25D6B]/35 bg-[#FFF2F4] text-[#B33F50]"));
  assert.ok(banner.includes("focus-visible:outline-[#B33F50]"));
  assert.ok(banner.includes('"w-3 bg-[#B33F50]" : "w-1 bg-[#B33F50]/65"'));
  assert.doesNotMatch(banner, /bg-\[#B33F50\] text-white/);
  assert.match(css,/from\s*\{\s*transform: translateY\(0\);\s*\}/);
  assert.match(css,/to\s*\{\s*transform: translateY\(-100%\);\s*\}/);
  assert.ok(css.includes("prefers-reduced-motion: reduce"));
});

test("Announcement panel has a compact two-line viewport and touch-friendly minimum", () => {
  const source = readFileSync("components/announcements/ServiceAnnouncements.tsx","utf8");
  const css = readFileSync("components/announcements/ServiceAnnouncementBanner.module.css","utf8");
  assert.ok(source.includes("min-h-[50px]"));
  assert.ok(css.includes("38px"));
});
