import test from "node:test";
import assert from "node:assert/strict";
import {
  bindingMatchesTarget, parseConfirmedReminderBinding, parseReminderTarget,
  reminderTargetKey, resolveReminderTarget, type ConfirmedReminderBinding, type ReminderTarget,
} from "../lib/notifications/reminder-binding.ts";

const checkInId = "10000000-0000-4000-8000-000000000001";
const otherCheckInId = "10000000-0000-4000-8000-000000000002";
const rehearsalId = "20000000-0000-4000-8000-000000000001";
const now = Date.parse("2030-01-06T02:59:59Z");
const formal: ConfirmedReminderBinding = {
  mode: "formal", serviceType: "主二堂", serviceDate: "2030-01-06", checkInId,
  rehearsalId: null, expiresAt: "2030-01-06T04:45:00Z",
};

test("formal check-in is independent from another timeline being viewed", () => {
  for (const viewed of ["主一堂", "主二堂", "六晚崇"]) {
    assert.deepEqual(resolveReminderTarget({ serviceType: "主二堂", checkInId, adminTestService: viewed }),
      { mode: "formal", serviceType: "主二堂", checkInId });
  }
  assert.deepEqual(resolveReminderTarget({ serviceType: "", checkInId: "", adminTestService: "主二堂" }),
    { mode: "admin-test", serviceType: "主二堂" });
  assert.deepEqual(resolveReminderTarget({ serviceType: "", checkInId: "" }), { mode: "none" });
});

test("partial formal state and incomplete rehearsal cannot fall back to an administrator test", () => {
  for (const partial of [{ serviceType: "主二堂", checkInId: "" }, { serviceType: "", checkInId },
    { serviceType: "主二堂", checkInId: "invalid" }]) {
    assert.deepEqual(resolveReminderTarget({ ...partial, adminTestService: "主一堂" }), { mode: "none" });
  }
  assert.deepEqual(resolveReminderTarget({ serviceType: "主二堂", checkInId, adminTestService: "主一堂", rehearsalMode: true }), { mode: "none" });
  assert.deepEqual(resolveReminderTarget({ serviceType: "主二堂", checkInId, rehearsalMode: true, rehearsalId }), { mode: "rehearsal", rehearsalId });
});

test("target parser rejects extra or cross-mode identity fields", () => {
  for (const target of [null, [], { mode: "none", serviceType: "主二堂" },
    { mode: "admin-test", serviceType: "主二堂", checkInId },
    { mode: "formal", serviceType: "主二堂", checkInId, rehearsalId },
    { mode: "formal", serviceType: "主二堂", checkInId: " " + checkInId },
    { mode: "formal", serviceType: "主二堂", checkInId: { toString: () => checkInId } },
    { mode: "rehearsal", rehearsalId: "invalid" }, { mode: "admin-test", serviceType: "其它堂" }]) {
    assert.equal(parseReminderTarget(target), null);
  }
  const targets: ReminderTarget[] = [{ mode: "none" }, { mode: "formal", serviceType: "主二堂", checkInId },
    { mode: "admin-test", serviceType: "主二堂" }, { mode: "rehearsal", rehearsalId }];
  for (const target of targets) assert.deepEqual(parseReminderTarget(target), target);
  assert.equal(new Set(targets.map(reminderTargetKey)).size, targets.length);
});

test("acknowledgement must match mode, service, exact check-in and a live expiry", () => {
  const target: ReminderTarget = { mode: "formal", serviceType: "主二堂", checkInId };
  assert.deepEqual(parseConfirmedReminderBinding(formal), formal);
  assert.equal(bindingMatchesTarget(target, formal, now), true);
  for (const binding of [{ ...formal, serviceType: "主一堂" as const }, { ...formal, checkInId: otherCheckInId },
    { ...formal, mode: "admin-test" as const, checkInId: null }, { ...formal, expiresAt: new Date(now).toISOString() }]) {
    assert.equal(bindingMatchesTarget(target, binding, now), false);
  }
  assert.equal(bindingMatchesTarget({ mode: "none" }, formal, now), false);
  assert.equal(bindingMatchesTarget({ mode: "none" }, null, now), true);
});

test("binding parser rejects malformed date, invalid expiry and hybrid identities", () => {
  for (const binding of [{ ...formal, serviceDate: "2030-02-30" }, { ...formal, serviceDate: "2030-1-6" },
    { ...formal, serviceType: "其它堂" }, { ...formal, expiresAt: "tomorrow" },
    { ...formal, expiresAt: "2030-01-06T12:00:00" }, { ...formal, expiresAt: null },
    { ...formal, rehearsalId }, { ...formal, mode: "admin-test" }, { ...formal, checkInId: null }]) {
    assert.equal(parseConfirmedReminderBinding(binding), null);
  }
});

test("rehearsal binding uses its actual session and preserves manual end instead of adding a TTL", () => {
  const binding: ConfirmedReminderBinding = { ...formal, mode: "rehearsal", checkInId: null, rehearsalId, expiresAt: null };
  assert.deepEqual(parseConfirmedReminderBinding(binding), binding);
  assert.equal(bindingMatchesTarget({ mode: "rehearsal", rehearsalId }, binding, now + 24 * 60 * 60_000), true);
  assert.equal(bindingMatchesTarget({ mode: "rehearsal", rehearsalId: otherCheckInId }, binding, now), false);
  assert.equal(parseConfirmedReminderBinding({ ...binding, expiresAt: formal.expiresAt }), null);
});
