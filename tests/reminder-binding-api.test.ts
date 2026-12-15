import test from "node:test";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { handleVersionedBindingRequest } from "../lib/notifications/binding-api.ts";

const userId = "10000000-0000-4000-8000-000000000001";
const sessionId = "20000000-0000-4000-8000-000000000001";
const checkInId = "30000000-0000-4000-8000-000000000001";
const rehearsalId = "40000000-0000-4000-8000-000000000001";
const intentId = "50000000-0000-4000-8000-000000000001";
const ec = createECDH("prime256v1"); ec.generateKeys();
const subscription = {
  endpoint: "https://web.push.apple.com/candidate-binding-api",
  keys: { p256dh: ec.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") },
};
const request = { action: "sync-binding", subscription, expectedRevision: 4, intentId,
  target: { mode: "formal", serviceType: "主二堂", checkInId } };
const row = {
  outcome: "bound", revision: 5, intent_id: intentId, enabled: true, mode: "formal",
  service_type: "主二堂", service_date: "2030-01-06", check_in_id: checkInId,
  rehearsal_id: null, expires_at: "2030-01-06T04:45:00.000Z", reason: null,
};

function setup(returned: unknown = row) {
  const calls: Array<{ name: string; parameters: Record<string, unknown> }> = [];
  const context = {
    userId, sessionId, roles: ["admin"], formalEnabled: true, adminTestEnabled: true,
    rehearsalEnabled: true, androidEnabled: false,
    rpc: async (name: string, parameters: Record<string, unknown>) => {
      calls.push({ name, parameters }); return { data: [returned], error: null };
    },
  };
  return { calls, context };
}

test("formal registration forwards the expected check-in and server identity, exposes only safe acknowledgement", async () => {
  const { context, calls } = setup();
  const result = await handleVersionedBindingRequest(request, context);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { outcome: "bound", enabled: true, revision: 5, intentId,
    binding: { mode: "formal", serviceType: "主二堂", serviceDate: "2030-01-06", checkInId,
      rehearsalId: null, expiresAt: row.expires_at } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "sync_background_reminder_binding");
  assert.deepEqual(calls[0].parameters, { p_user_id: userId, p_session_id: sessionId,
    p_endpoint: subscription.endpoint, p_p256dh: subscription.keys.p256dh, p_auth_secret: subscription.keys.auth,
    p_expected_revision: 4, p_intent_id: intentId, p_mode: "formal", p_service_type: "主二堂",
    p_expected_check_in_id: checkInId, p_rehearsal_id: null });
  const serialized = JSON.stringify(result.body);
  for (const secret of [subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, userId, sessionId]) {
    assert.equal(serialized.includes(secret), false);
  }
});

test("forged identities, time, extra target fields and unsafe revisions are rejected before SQL", async () => {
  for (const bad of [
    { ...request, userId: "someone-else" }, { ...request, p_at: "2030-01-06" },
    { ...request, target: { ...request.target, assignmentId: checkInId } },
    { ...request, expectedRevision: -1 }, { ...request, expectedRevision: 1.2 },
    { ...request, expectedRevision: "4" }, { ...request, expectedRevision: Number.MAX_SAFE_INTEGER + 1 },
    { ...request, intentId: " " + intentId }, { ...request, target: { ...request.target, checkInId: "bad" } },
  ]) {
    const { context, calls } = setup();
    assert.equal((await handleVersionedBindingRequest(bad, context)).status, 400);
    assert.equal(calls.length, 0);
  }
});

test("ordinary volunteers cannot register admin tests or rehearsal via the versioned path", async () => {
  for (const target of [{ mode: "admin-test", serviceType: "主二堂" }, { mode: "rehearsal", rehearsalId }]) {
    const { context, calls } = setup(); context.roles = ["volunteer"];
    assert.equal((await handleVersionedBindingRequest({ ...request, target }, context)).status, 403);
    assert.equal(calls.length, 0);
  }
});

test("formal rejection cannot call an admin registration and reports committed stop separately from conflict", async () => {
  const blocked = { ...row, outcome: "blocked", enabled: false, mode: "off", check_in_id: null,
    service_type: null, service_date: null, expires_at: null, reason: "check_in_mismatch" };
  const { context, calls } = setup(blocked);
  const result = await handleVersionedBindingRequest(request, context);
  assert.equal(result.status, 409);
  assert.deepEqual(result.body, { outcome: "blocked", enabled: false, revision: 5, intentId, binding: null });
  assert.deepEqual(calls.map(call => call.parameters.p_mode), ["formal"]);
  const conflict = setup({ ...row, outcome: "conflict", intent_id: "50000000-0000-4000-8000-000000000002" });
  assert.equal((await handleVersionedBindingRequest(request, conflict.context)).body.outcome, "conflict");
  const emptyConflict = setup({ ...blocked, outcome: "conflict", revision: 0, intent_id: null });
  assert.equal((await handleVersionedBindingRequest(request, emptyConflict.context)).status, 409);
});

test("rollout OFF prevents registration but never prevents owned state reads or explicit stop", async () => {
  const off = { ...row, outcome: "disabled", enabled: false, mode: "off", check_in_id: null,
    service_type: null, service_date: null, expires_at: null };
  const { context, calls } = setup(off);
  context.formalEnabled = false; context.adminTestEnabled = false; context.rehearsalEnabled = false;
  assert.equal((await handleVersionedBindingRequest(request, context)).status, 503);
  assert.equal(calls.length, 0);
  assert.equal((await handleVersionedBindingRequest({ ...request, target: { mode: "none" } }, context)).status, 200);
  assert.equal(calls[0].parameters.p_mode, "off");
  const state = await handleVersionedBindingRequest({ action: "binding-state", subscription }, context);
  assert.deepEqual(state, { status: 200, body: { revision: 5, binding: null } });
  assert.equal(calls[1].name, "get_background_reminder_binding_state");
});

test("Android remains independently gated, including when formal mode is enabled", async () => {
  const fcm = { ...subscription, endpoint: "https://fcm.googleapis.com/fcm/send/candidate_binding_api" };
  const { context, calls } = setup();
  assert.equal((await handleVersionedBindingRequest({ ...request, subscription: fcm }, context)).status, 400);
  assert.equal(calls.length, 0);
  context.androidEnabled = true;
  assert.equal((await handleVersionedBindingRequest({ ...request, subscription: fcm }, context)).status, 200);
});

test("rehearsal acknowledgement retains its server-owned service and manual-end expiry", async () => {
  const { context } = setup({ ...row, mode: "rehearsal", check_in_id: null, rehearsal_id: rehearsalId, expires_at: null });
  context.roles = ["coordinator"];
  const result = await handleVersionedBindingRequest({ ...request, target: { mode: "rehearsal", rehearsalId } }, context);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.binding, { mode: "rehearsal", serviceType: "主二堂", serviceDate: "2030-01-06",
    checkInId: null, rehearsalId, expiresAt: null });
});

test("mismatched acknowledgements and malformed database output never claim a successful binding", async () => {
  for (const bad of [
    { ...row, service_type: "主一堂" }, { ...row, check_in_id: rehearsalId },
    { ...row, intent_id: rehearsalId }, { ...row, revision: "9007199254740993" },
    { ...row, expires_at: "2020-01-01T00:00:00Z" }, { ...row, enabled: false },
    { ...row, outcome: "disabled" }, { ...row, service_date: "2030-02-30" },
  ]) {
    assert.equal((await handleVersionedBindingRequest(request, setup(bad).context)).status, 503);
  }
  const { context } = setup();
  context.rpc = async () => { throw Error("sensitive database error"); };
  assert.deepEqual(await handleVersionedBindingRequest(request, context), {
    status: 503, body: { error: "尚未確認通知綁定，請重試。" },
  });
});
