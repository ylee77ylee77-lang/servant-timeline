import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  createReminderBindingIntent, currentReminderIntent, invalidateLocalReminderIntent,
  getBackgroundDeviceConfig,
  prepareBackgroundDevice,
  isCurrentReminderBindingIntent, isReminderIntentStorageEvent, nextReminderIntent,
  revokeBackgroundDevice, subscribeFromGesture, syncBackgroundDevice, writeReminderConsent,
  type PreparedReminder,
} from "../lib/notifications/background-device-client.ts";
import { type ConfirmedReminderBinding, type ReminderTarget } from "../lib/notifications/reminder-binding.ts";

const owner = "binding-fixture-owner";
const checkInId = "10000000-0000-4000-8000-000000000001";
const rehearsalId = "20000000-0000-4000-8000-000000000001";
type RequestBody = { action: string; target: ReminderTarget; expectedRevision: number; intentId: string; subscription: unknown };
type Handler = (body: RequestBody) => Response | Promise<Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function bindingFor(target: ReminderTarget): ConfirmedReminderBinding | null {
  if (target.mode === "none") return null;
  return {
    mode: target.mode,
    serviceType: target.mode === "rehearsal" ? "主二堂" : target.serviceType,
    serviceDate: "2030-01-06",
    checkInId: target.mode === "formal" ? target.checkInId : null,
    rehearsalId: target.mode === "rehearsal" ? target.rehearsalId : null,
    expiresAt: target.mode === "rehearsal" ? null : new Date(Date.now() + 60 * 60_000).toISOString(),
  };
}

function acknowledge(body: RequestBody, revision = body.expectedRevision + 1) {
  return { outcome: body.target.mode === "none" ? "disabled" : "bound", enabled: body.target.mode !== "none",
    revision, intentId: body.intentId, binding: bindingFor(body.target) };
}

function browser(t: TestContext, handler?: Handler) {
  const storage = new Map<string, string>();
  const requests: RequestBody[] = [];
  const permission = { permission: "granted" as NotificationPermission };
  const counters = { subscribe: 0, unsubscribe: 0, locks: 0 };
  let active = true;
  const sub = {
    endpoint: "https://web.push.apple.com/p0-local-fixture",
    toJSON: () => ({ endpoint: "https://web.push.apple.com/p0-local-fixture", keys: { p256dh: "fixture-public-key", auth: "fixture-auth-bytes" } }),
    unsubscribe: async () => { counters.unsubscribe++; active = false; return true; },
  } as unknown as PushSubscription;
  const registration = {
    active: { scriptURL: "https://example.invalid/background-reminder-sw.js" },
    pushManager: {
      getSubscription: async () => active ? sub : null,
      subscribe: () => { counters.subscribe++; active = true; return Promise.resolve(sub); },
    },
  } as unknown as ServiceWorkerRegistration;
  const prepared: PreparedReminder = { registration, publicKey: new Uint8Array(65) };
  const original = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (name: string, value: unknown) => {
    original.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  };
  setGlobal("window", {
    localStorage: { getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
  });
  setGlobal("navigator", { userAgent: "iPhone", platform: "iPhone", maxTouchPoints: 1,
    serviceWorker: { getRegistration: async () => registration },
    locks: { request: async (_name: string, job: () => Promise<unknown>) => { counters.locks++; return job(); } },
  });
  setGlobal("Notification", permission);
  setGlobal("location", { origin: "https://example.invalid" });
  setGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as RequestBody;
    requests.push(body);
    if (handler) return handler(body);
    if (body.action === "binding-state") return json({ revision: 0, binding: null });
    if (body.action === "disable") return json({ enabled: false });
    return json(acknowledge(body));
  });
  t.after(() => {
    for (const [name, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  assert.equal(writeReminderConsent(owner, true, "push"), true);
  return { prepared, sub, requests, storage, counters, permission,
    sync: (target: ReminderTarget, extra: Partial<Parameters<typeof syncBackgroundDevice>[0]> = {}) =>
      syncBackgroundDevice({ prepared, accessToken: "local-fixture-token", userId: owner, enabled: true, target,
        formalEnabled: true, adminTestEnabled: true, rehearsalEnabled: true, ...extra }) };
}

test("主二堂 selection is sent once as an explicit administrator target and shown only after matching acknowledgement", async t => {
  const env = browser(t);
  const result = await env.sync({ mode: "admin-test", serviceType: "主二堂" });
  assert.equal(result.state, "bound");
  assert.equal(result.binding?.serviceType, "主二堂");
  assert.match(result.message, /^主二堂/);
  assert.deepEqual(env.requests.map(r => r.action), ["binding-state", "sync-binding"]);
  assert.deepEqual(env.requests[1].target, { mode: "admin-test", serviceType: "主二堂" });
  assert.equal(env.counters.locks, 1);
  for (const value of env.storage.values()) {
    assert.doesNotMatch(value, /fixture-token|fixture-public-key|fixture-auth-bytes|web\.push\.apple\.com/);
  }
});

test("formal 409 is terminal for that mode and cannot register an administrator test", async t => {
  const env = browser(t, body => body.action === "binding-state" ? json({ revision: 3 }) : json({
    outcome: "blocked", enabled: false, revision: 4, intentId: body.intentId, binding: null,
  }, 409));
  const result = await env.sync({ mode: "formal", serviceType: "主二堂", checkInId });
  assert.equal(result.state, "error");
  assert.equal(result.retryable, false);
  assert.match(result.message, /舊堂次提醒已停止/);
  assert.equal(env.requests.length, 2);
  assert.deepEqual(env.requests[1].target, { mode: "formal", serviceType: "主二堂", checkInId });
});

test("mode/service/check-in/intent/revision mismatches never produce a confirmed binding", async t => {
  const corruptions = [
    (ack: ReturnType<typeof acknowledge>) => ({ ...ack, binding: { ...ack.binding, serviceType: "主一堂" } }),
    (ack: ReturnType<typeof acknowledge>) => ({ ...ack, binding: { ...ack.binding, mode: "admin-test", checkInId: null } }),
    (ack: ReturnType<typeof acknowledge>) => ({ ...ack, binding: { ...ack.binding, checkInId: "10000000-0000-4000-8000-000000000002" } }),
    (ack: ReturnType<typeof acknowledge>) => ({ ...ack, intentId: "30000000-0000-4000-8000-000000000001" }),
    (ack: ReturnType<typeof acknowledge>) => ({ ...ack, revision: 99 }),
    (ack: ReturnType<typeof acknowledge>) => ({ ...ack, binding: { ...ack.binding, expiresAt: new Date(Date.now() - 1).toISOString() } }),
    () => ({ enabled: true, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  ];
  let corrupt = corruptions[0];
  const env = browser(t, body => body.action === "binding-state" ? json({ revision: 0 }) : json(corrupt(acknowledge(body))));
  for (corrupt of corruptions) {
    const result = await env.sync({ mode: "formal", serviceType: "主二堂", checkInId });
    assert.equal(result.state, "error");
    assert.equal(result.binding, null);
    assert.equal(result.retryable, false);
  }
});

test("a CAS conflict reads a fresh revision once without switching reminder mode", async t => {
  let reads = 0, writes = 0;
  const env = browser(t, body => {
    if (body.action === "binding-state") return json({ revision: reads++ ? 2 : 0 });
    if (!writes++) return json({ outcome: "conflict", revision: 2, intentId: null, enabled: true, binding: null }, 409);
    assert.equal(body.expectedRevision, 2);
    return json(acknowledge(body));
  });
  const result = await env.sync({ mode: "admin-test", serviceType: "主二堂" });
  assert.equal(result.state, "bound");
  assert.equal(reads, 2);
  assert.equal(writes, 2);
  const intents = env.requests.filter(r => r.action === "sync-binding").map(r => r.intentId);
  assert.equal(new Set(intents).size, 1);
});

test("repeated CAS conflicts stop after two attempts and defer to the hook's bounded retry policy", async t => {
  const env = browser(t, body => body.action === "binding-state" ? json({ revision: 3 })
    : json({ outcome: "conflict", revision: 4, intentId: null }, 409));
  const result = await env.sync({ mode: "admin-test", serviceType: "主二堂" });
  assert.equal(result.state, "error");
  assert.equal(result.retryable, true);
  assert.equal(env.requests.length, 4);
});

test("idempotent successful retry may acknowledge the revision already returned by the fresh read", async t => {
  const env = browser(t, body => body.action === "binding-state" ? json({ revision: 7 })
    : json(acknowledge(body, 7)));
  const result = await env.sync({ mode: "formal", serviceType: "主二堂", checkInId });
  assert.equal(result.state, "bound");
});

test("late response from an older service cannot overwrite the visible binding", async t => {
  let resolveOld!: (response: Response) => void;
  let receivedOld!: () => void;
  const oldStarted = new Promise<void>(resolve => { receivedOld = resolve; });
  const env = browser(t, body => {
    if (body.action === "binding-state") return json({ revision: 0 });
    if (body.target.mode === "admin-test" && body.target.serviceType === "主一堂") {
      receivedOld();
      return new Promise(resolve => { resolveOld = resolve; });
    }
    return json(acknowledge(body));
  });
  const old = env.sync({ mode: "admin-test", serviceType: "主一堂" });
  await oldStarted;
  const latest = env.sync({ mode: "admin-test", serviceType: "主二堂" });
  resolveOld(json(acknowledge(env.requests.find(r => r.action === "sync-binding")!)));
  assert.equal((await old).state, "syncing");
  assert.equal((await latest).binding?.serviceType, "主二堂");
});

test("an older timed-out POST cannot apply over a newer CAS binding", async t => {
  let revision = 0;
  let actual: ReminderTarget = { mode: "none" };
  let applyOld!: () => Response;
  const apply = (body: RequestBody) => {
    if (body.expectedRevision !== revision) return json({ outcome: "conflict", revision, intentId: null }, 409);
    actual = body.target;
    revision++;
    return json(acknowledge(body, revision));
  };
  const env = browser(t, body => {
    if (body.action === "binding-state") return json({ revision });
    if (body.target.mode === "admin-test" && body.target.serviceType === "主一堂") {
      applyOld = () => apply(body);
      throw new Error("simulated response timeout");
    }
    return apply(body);
  });
  const old = await env.sync({ mode: "admin-test", serviceType: "主一堂" });
  assert.equal(old.retryable, true);
  const latest = await env.sync({ mode: "admin-test", serviceType: "主二堂" });
  assert.equal(latest.state, "bound");
  assert.equal(applyOld().status, 409);
  assert.deepEqual(actual, { mode: "admin-test", serviceType: "主二堂" });
  assert.equal(revision, 1);
});

test("a newer shared intent invalidates an old tab before it can post a binding", async t => {
  let resolveState!: (response: Response) => void;
  let stateStarted!: () => void;
  const started = new Promise<void>(resolve => { stateStarted = resolve; });
  const env = browser(t, () => {
    stateStarted();
    return new Promise(resolve => { resolveState = resolve; });
  });
  const intentId = createReminderBindingIntent(owner);
  const sync = env.sync({ mode: "admin-test", serviceType: "主一堂" }, { intentId });
  await started;
  const latest = createReminderBindingIntent(owner);
  assert.equal(isCurrentReminderBindingIntent(owner, intentId), false);
  assert.equal(isCurrentReminderBindingIntent(owner, latest), true);
  resolveState(json({ revision: 0 }));
  assert.equal((await sync).state, "syncing");
  assert.deepEqual(env.requests.map(r => r.action), ["binding-state"]);
});

test("OFF or account change cancels pending binding before registration", async t => {
  let resolveState!: (response: Response) => void;
  let stateStarted!: () => void;
  const started = new Promise<void>(resolve => { stateStarted = resolve; });
  const env = browser(t, () => {
    stateStarted();
    return new Promise(resolve => { resolveState = resolve; });
  });
  const sync = env.sync({ mode: "formal", serviceType: "主二堂", checkInId });
  await started;
  nextReminderIntent();
  writeReminderConsent("other-account", true, "push");
  resolveState(json({ revision: 0 }));
  assert.equal((await sync).state, "syncing");
  assert.equal(env.requests.length, 1);
});

test("known-disabled target stops the old binding and does not enable another mode", async t => {
  const env = browser(t);
  const result = await env.sync({ mode: "admin-test", serviceType: "主二堂" }, { adminTestEnabled: false });
  assert.deepEqual(env.requests[1].target, { mode: "none" });
  assert.equal(result.state, "error");
  assert.equal(result.retryable, false);
  assert.match(result.message, /舊提醒已停止/);
  assert.equal(env.counters.unsubscribe, 0);
});

test("rehearsal returns its actual service with no artificial expiry", async t => {
  const env = browser(t);
  const result = await env.sync({ mode: "rehearsal", rehearsalId });
  assert.equal(result.state, "bound");
  assert.equal(result.binding?.mode, "rehearsal");
  assert.equal(result.binding?.expiresAt, null);
  assert.equal(result.binding?.rehearsalId, rehearsalId);
});

test("transport failures may retry but authorization denials do not automatically retry", async t => {
  let status = 503;
  const env = browser(t, () => json({ error: "fixture" }, status));
  for (status of [401, 403, 500, 503]) {
    const result = await env.sync({ mode: "admin-test", serviceType: "主二堂" });
    assert.equal(result.state, "error");
    assert.equal(result.retryable, status >= 500);
  }
});

test("subscribe is synchronous from the user gesture and OFF revokes both paths", async t => {
  const env = browser(t);
  const promise = subscribeFromGesture(env.prepared);
  assert.equal(env.counters.subscribe, 1, "browser API must already have been called before the first await");
  await promise;
  assert.equal(await revokeBackgroundDevice("local-fixture-token"), true);
  assert.equal(env.counters.unsubscribe, 1);
  assert.deepEqual(env.requests.map(r => r.action), ["binding-state", "sync-binding"]);
  assert.deepEqual(env.requests[1].target, { mode: "none" });
});

test("external authorization intent invalidates pending permission without emitting a competing nonce", t => {
  const env = browser(t);
  const epoch = nextReminderIntent();
  assert.equal(currentReminderIntent(epoch), true);
  const saved = new Map(env.storage);
  invalidateLocalReminderIntent();
  assert.equal(currentReminderIntent(epoch), false);
  assert.deepEqual(env.storage, saved);
  assert.equal(isReminderIntentStorageEvent("unrelated"), false);
  for (const key of saved.keys()) assert.equal(isReminderIntentStorageEvent(key), true);
  assert.equal(isReminderIntentStorageEvent(null), true);
});

test("only an explicit disabled configuration is OFF; HTTP and malformed responses stay errors on iPhone", async t => {
  browser(t);
  let response = json({ enabled: false, publicKey: null });
  globalThis.fetch = async () => response.clone();
  assert.equal(await getBackgroundDeviceConfig("local-fixture-token", true), null);
  for (response of [json({}, 200), json({ enabled: true, publicKey: null }),
    json({ enabled: false, publicKey: "unexpected" }), json({ error: "fixture" }, 503)]) {
    await assert.rejects(getBackgroundDeviceConfig("local-fixture-token", true));
    await assert.rejects(getBackgroundDeviceConfig("local-fixture-token", false, true));
  }
});

test("a cancelled queued sync cannot publish a competing shared intent", async t => {
  const env = browser(t);
  const intentId = createReminderBindingIntent(owner);
  const before = new Map(env.storage);
  const result = await env.sync({ mode: "admin-test", serviceType: "主一堂" }, { isCurrent: () => false });
  assert.equal(result.state, "syncing");
  assert.equal(isCurrentReminderBindingIntent(owner, intentId), true);
  assert.deepEqual(env.storage, before);
  assert.equal(env.requests.length, 0);
});

test("an old account's deferred preparation cannot unsubscribe the next account's subscription", async t => {
  const env = browser(t);
  let current = true;
  let resolveSubscription!: (sub: PushSubscription) => void;
  let subscriptionRequested!: () => void;
  const requested = new Promise<void>(resolve => { subscriptionRequested = resolve; });
  Object.assign(navigator.serviceWorker, { register: async () => env.prepared.registration,
    ready: Promise.resolve(env.prepared.registration) });
  env.prepared.registration.pushManager.getSubscription = () => {
    subscriptionRequested();
    return new Promise(resolve => { resolveSubscription = resolve; });
  };
  const key = Buffer.alloc(65); key[0] = 4;
  const preparing = prepareBackgroundDevice(key.toString("base64url"), owner, () => current);
  await requested;
  current = false;
  writeReminderConsent("new-account", true, "push");
  let removed = false;
  resolveSubscription({ unsubscribe: async () => { removed = true; return true; } } as unknown as PushSubscription);
  await assert.rejects(preparing, /Preparation superseded/);
  assert.equal(removed, false);
});

test("OFF before the first binding creates a durable CAS tombstone even if browser unsubscribe fails", async t => {
  let revision = 0;
  let actual: ReminderTarget = { mode: "none" };
  let applyLateRegistration!: () => Response;
  const apply = (body: RequestBody) => {
    if (body.expectedRevision !== revision) return json({ outcome: "conflict", revision, intentId: null }, 409);
    actual = body.target;
    revision++;
    return json(acknowledge(body, revision));
  };
  const env = browser(t, body => {
    if (body.action === "binding-state") return json({ revision });
    if (body.target.mode === "admin-test") {
      applyLateRegistration = () => apply(body);
      throw new Error("first registration response timed out before commit");
    }
    return apply(body);
  });
  env.sub.unsubscribe = async () => false;
  assert.equal((await env.sync({ mode: "admin-test", serviceType: "主二堂" })).retryable, true);
  nextReminderIntent();
  writeReminderConsent(owner, false);
  assert.equal(await revokeBackgroundDevice("local-fixture-token"), true);
  assert.equal(revision, 1);
  assert.deepEqual(actual, { mode: "none" });
  assert.equal(applyLateRegistration().status, 409);
  assert.deepEqual(actual, { mode: "none" });
  assert.equal(env.requests.some(r => r.action === "disable"), false, "legacy 200 must not substitute for the durable OFF acknowledgement");
});

test("OFF cannot claim success from an incomplete server response if local unsubscribe failed", async t => {
  let acknowledgedRevision: number | undefined = undefined;
  const env = browser(t, body => body.action === "binding-state" ? json({ revision: 0 })
    : json(acknowledgedRevision === undefined ? { enabled: false } : acknowledge(body, acknowledgedRevision)));
  env.sub.unsubscribe = async () => false;
  assert.equal(await revokeBackgroundDevice("local-fixture-token"), false);
  acknowledgedRevision = 0;
  assert.equal(await revokeBackgroundDevice("local-fixture-token"), false, "revision zero cannot prove a durable OFF tombstone");
});

test("a superseded revocation cannot unsubscribe a later account after a deferred subscription lookup", async t => {
  const env = browser(t);
  let current = true;
  let resolveSubscription!: (sub: PushSubscription) => void;
  let subscriptionRequested!: () => void;
  const requested = new Promise<void>(resolve => { subscriptionRequested = resolve; });
  env.prepared.registration.pushManager.getSubscription = () => {
    subscriptionRequested();
    return new Promise(resolve => { resolveSubscription = resolve; });
  };
  const stopping = revokeBackgroundDevice("local-fixture-token", () => current);
  await requested;
  current = false;
  resolveSubscription(env.sub);
  assert.equal(await stopping, false);
  assert.equal(env.counters.unsubscribe, 0);
  assert.equal(env.requests.length, 0);
});
