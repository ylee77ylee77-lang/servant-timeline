import assert from "node:assert/strict";
import test from "node:test";
import { buildServingPeerIds } from "../lib/communications/serving-presence.ts";
import { getServiceActivationState } from "../lib/services/service-activation.ts";

const services = [
  { id: "first", service_date: "2026-12-20", service_type: "主一堂", status: "published" },
  { id: "second", service_date: "2026-12-20", service_type: "主二堂", status: "published" },
  { id: "yesterday", service_date: "2026-12-19", service_type: "六晚崇", status: "published" },
  { id: "ended", service_date: "2026-12-20", service_type: "主一堂", status: "completed" },
  { id: "cancelled", service_date: "2026-12-20", service_type: "主一堂", status: "cancelled" },
];
function check(user_id: string, service_id: string, status = "checked_in", checked_in_at = "2026-12-20T08:00:00+08:00") {
  return { user_id, service_id, status, checked_in_at };
}
function params(time: string) {
  const now = new Date(time);
  return { now, activation: getServiceActivationState(now), services,
    peerIds: ["lead", "deputy", "admin", "eligible", "unconfirmed", "future"],
    adminIds: ["admin"],
    assignments: [{ user_id: "deputy", service_id: "first", role_label: "副總招", status: "scheduled" }],
    checkIns: [] as ReturnType<typeof check>[],
  };
}

test("only current real check-ins in eligible contacts count as serving", () => {
  const p = params("2026-12-20T09:00:00+08:00");
  p.checkIns = [
    check("lead", "second"), // lead's early second service check-in
    check("deputy", "second"), // deputy's regular window not yet open
    check("admin", "second"), // admin does not use the lead window
    check("eligible", "first", "station_confirmed"),
    check("unconfirmed", "first", "cancelled"),
    check("unconfirmed", "yesterday"),
    check("unconfirmed", "ended"),
    check("unconfirmed", "cancelled"),
    check("future", "first", "checked_in", "2026-12-20T11:00:00+08:00"),
    check("outsider", "first"),
  ];
  assert.deepEqual(buildServingPeerIds(p), ["lead", "eligible"]);
});

test("lead first service ends at 10:45, while regular window follows current activation", () => {
  const p = params("2026-12-20T10:44:59+08:00");
  p.checkIns = [check("lead", "first"), check("deputy", "first"), check("admin", "first")];
  assert.deepEqual(buildServingPeerIds(p), ["lead", "deputy", "admin"]);
  const now = new Date("2026-12-20T10:45:00+08:00");
  assert.deepEqual(buildServingPeerIds({ ...p, now, activation: getServiceActivationState(now) }), ["deputy", "admin"]);
  const end = new Date("2026-12-20T12:45:00+08:00");
  assert.deepEqual(buildServingPeerIds({ ...p, now: end, activation: getServiceActivationState(end) }), []);
});

test("switching service uses the corrected real record and cancelled old record does not count", () => {
  const p = params("2026-12-20T10:15:00+08:00");
  p.checkIns = [check("lead", "first", "cancelled"), check("lead", "second")];
  assert.deepEqual(buildServingPeerIds(p), ["lead"]);
  assert.deepEqual(buildServingPeerIds({ ...p, checkIns: [check("lead", "first", "cancelled")] }), []);
});

test("no formal check-in or wrong date never shows the serving check", () => {
  const p = params("2026-12-20T09:00:00+08:00");
  assert.deepEqual(buildServingPeerIds(p), []);
  assert.deepEqual(buildServingPeerIds({ ...p, checkIns: [check("lead", "yesterday")] }), []);
  const weekday = new Date("2026-12-21T09:00:00+08:00");
  assert.deepEqual(buildServingPeerIds({ ...p, now: weekday, activation: getServiceActivationState(weekday), checkIns: [check("lead", "first")] }), []);
});
