import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import * as client from "../lib/notifications/background-device-client.ts";
import * as binding from "../lib/notifications/reminder-binding.ts";
import { runReminderSyncCycle } from "../lib/notifications/reminder-sync-cycle.ts";
import type { useBackgroundReminders } from "../components/notification/useBackgroundReminders.ts";

type HookInput = Parameters<typeof useBackgroundReminders>[0];
type HookResult = ReturnType<typeof useBackgroundReminders>;
type SyncInput = Parameters<typeof client.syncBackgroundDevice>[0];
type Config = typeof client.getBackgroundDeviceConfig;
const userId = "00000000-0000-4000-8000-000000000001";
const source = ts.transpileModule(fs.readFileSync("components/notification/useBackgroundReminders.ts", "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function harness(options: { config?: Config; sync?: typeof client.syncBackgroundDevice } = {}) {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "https://test.invalid/" });
  const installed = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    installed.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  Object.defineProperty(dom.window.navigator, "userAgent", { value: "iPhone AppleWebKit Safari" });
  Object.defineProperty(dom.window.navigator, "serviceWorker", { value: {} });
  Object.defineProperty(dom.window, "isSecureContext", { value: true });
  Object.defineProperty(dom.window, "matchMedia", { value: () => ({ matches: true }) });
  Object.defineProperty(dom.window, "Notification", { value: { permission: "granted" } });
  Object.defineProperty(dom.window, "PushManager", { value: {} });
  install("window", dom.window);
  install("document", dom.window.document);
  install("navigator", dom.window.navigator);
  install("Notification", dom.window.Notification);
  install("IS_REACT_ACT_ENVIRONMENT", true);

  client.nextReminderIntent();
  client.writeReminderConsent(userId, true, "push");
  let prepareCalls = 0, revokeCalls = 0, subscribeCalls = 0;
  const syncCalls: SyncInput[] = [];
  let config: Config = options.config ?? (async () => "test-public-key");
  const sub = { unsubscribe: async () => true } as PushSubscription;
  const prepared: client.PreparedReminder = {
    registration: { pushManager: { getSubscription: async () => sub } } as unknown as ServiceWorkerRegistration,
    publicKey: new Uint8Array([1]),
  };
  function bound(input: SyncInput): client.DeviceSyncStatus {
    const target = input.target;
    if (target.mode === "none") return { state: "waiting", message: "尚未選擇提醒堂次", binding: null };
    if (target.mode === "admin-test" && input.adminTestEnabled === false) {
      return { state: "error", message: "管理員提醒尚未開放", retryable: false, action: "retry" };
    }
    const confirmed: binding.ConfirmedReminderBinding = {
      mode: target.mode,
      serviceType: target.mode === "rehearsal" ? "主一堂" : target.serviceType,
      serviceDate: "2030-01-06",
      checkInId: target.mode === "formal" ? target.checkInId : null,
      rehearsalId: target.mode === "rehearsal" ? target.rehearsalId : null,
      expiresAt: target.mode === "rehearsal" ? null : new Date(Date.now() + 60_000).toISOString(),
    };
    return { state: "bound", message: confirmed.serviceType + "｜已確認", binding: confirmed };
  }
  let sync: typeof client.syncBackgroundDevice = options.sync ?? (async input => bound(input));
  let timerId = 0;
  const timers = new Map<number, { task: () => void; delay: number }>();
  const mockClient = {
    ...client,
    getBackgroundDeviceConfig: (...args: Parameters<Config>) => config(...args),
    getBackgroundPreviewConfig: async () => null,
    prepareBackgroundDevice: async () => { prepareCalls++; return prepared; },
    subscribeFromGesture: () => { subscribeCalls++; return Promise.resolve(sub); },
    revokeBackgroundDevice: async () => { revokeCalls++; return true; },
    syncBackgroundDevice: (input: SyncInput) => { syncCalls.push(input); return sync(input); },
  };
  const exports: { useBackgroundReminders?: typeof useBackgroundReminders } = {};
  vm.runInNewContext(source, {
    exports,
    require: (name: string) => {
      if (name === "react") return React;
      if (name === "@/lib/notifications/background-device-client") return mockClient;
      if (name === "@/lib/notifications/reminder-binding") return binding;
      if (name === "@/lib/notifications/reminder-sync-cycle") return {
        runReminderSyncCycle: <T,>(input: Parameters<typeof runReminderSyncCycle<T>>[0]) => runReminderSyncCycle({
          ...input,
          schedule: (task, delay) => {
            timers.set(++timerId, { task, delay });
            return timerId as unknown as ReturnType<typeof setTimeout>;
          },
          cancelScheduled: timer => { timers.delete(timer as unknown as number); },
        }),
      };
      throw new Error("Unexpected hook dependency: " + name);
    },
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    Notification: dom.window.Notification, Date,
  }, { filename: "useBackgroundReminders.tested.js" });
  const useHook = exports.useBackgroundReminders!;
  let result!: HookResult;
  let enabledValue = true;
  let input: Omit<HookInput, "onEnabledChange"> = {
    accessToken: "test-token", userId, loaded: true, enabled: true, now: Date.now(),
    serviceType: "", checkInId: "", allowPreview: true,
    adminTestService: "主二堂", allowRehearsal: true, rehearsalMode: false, rehearsalId: "",
  };
  function Harness({ settings }: { settings: typeof input }) {
    const [enabled, setEnabled] = React.useState(settings.enabled);
    enabledValue = enabled;
    result = useHook({ ...settings, enabled, onEnabledChange: setEnabled });
    return null;
  }
  const root = createRoot(dom.window.document.getElementById("root")!);
  const flush = () => act(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });
  const render = async (patch: Partial<typeof input> = {}) => {
    input = { ...input, ...patch };
    await act(async () => { root.render(React.createElement(Harness, { settings: input })); });
    await flush();
  };
  await render();
  return {
    window: dom.window, syncCalls, timers, render, flush, bound,
    get result() { return result; }, get enabled() { return enabledValue; },
    get prepareCalls() { return prepareCalls; }, get revokeCalls() { return revokeCalls; }, get subscribeCalls() { return subscribeCalls; },
    setConfig: (next: Config) => { config = next; }, setSync: (next: typeof client.syncBackgroundDevice) => { sync = next; },
    act: async (action: () => void) => {
      await act(async () => { action(); await new Promise<void>(resolve => setImmediate(resolve)); });
      await flush();
    },
    tick: async () => {
      const next = timers.entries().next().value;
      assert.ok(next, "a pending retry must exist");
      timers.delete(next[0]);
      await act(async () => { next[1].task(); });
      await flush();
      return next[1].delay;
    },
    close: async () => {
      await act(async () => { root.unmount(); });
      dom.window.close();
      for (const [key, descriptor] of installed) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

test("React hook retries an unknown iPhone optional configuration without treating it as disabled", async () => {
  let adminAttempts = 0;
  const h = await harness({ config: async (_token, admin) => {
    if (admin && ++adminAttempts < 3) throw new Error("temporary network error");
    return "test-public-key";
  } });
  try {
    assert.equal(h.result.status?.state, "error");
    assert.equal(h.syncCalls.length, 0);
    assert.equal(h.revokeCalls, 0);
    assert.equal(await h.tick(), 1_000);
    assert.equal(await h.tick(), 2_000);
    assert.equal(h.result.status?.state, "bound");
    assert.equal(h.result.status?.binding?.serviceType, "主二堂");
    assert.equal(h.prepareCalls, 1);
    assert.equal(h.revokeCalls, 0);
    assert.equal(h.timers.size, 0);
  } finally { await h.close(); }
});

test("React hook reuses preparation on refresh and distinguishes disabled configuration from failure", async () => {
  const h = await harness();
  try {
    await h.act(() => h.result.refresh());
    assert.equal(h.prepareCalls, 1);
    assert.equal(h.revokeCalls, 0);
    h.setConfig(async (_token, admin) => admin ? null : "test-public-key");
    await h.act(() => h.result.refresh());
    assert.equal(h.result.adminTimelineTestEnabled, false);
    assert.equal(h.syncCalls.at(-1)?.adminTestEnabled, false);
    assert.equal(h.result.status?.state, "error");
    assert.equal(h.timers.size, 0);
    assert.equal(h.enabled, true, "permission consent remains separate from confirmed binding");
  } finally { await h.close(); }
});

test("React hook drops a late old-hall acknowledgement after switching to 主二堂", async () => {
  const old = deferred<client.DeviceSyncStatus>();
  const h = await harness();
  try {
    h.setSync(async input => input.target.mode === "admin-test" && input.target.serviceType === "主一堂" ? old.promise : h.bound(input));
    await h.render({ adminTestService: "主一堂" });
    const oldInput = h.syncCalls.at(-1)!;
    assert.equal(h.result.status?.state, "syncing");
    await h.render({ adminTestService: "主二堂" });
    assert.equal(h.result.status?.binding?.serviceType, "主二堂");
    await h.act(() => old.resolve(h.bound(oldInput)));
    assert.equal(h.result.status?.binding?.serviceType, "主二堂");
    assert.equal(h.prepareCalls, 1);
  } finally { await h.close(); }
});

test("React hook cancels old target retries and retries only the latest selected target", async () => {
  const h = await harness();
  try {
    h.setSync(async input => input.target.mode === "admin-test" && input.target.serviceType === "主一堂"
      ? { state: "error", message: "offline", action: "retry", retryable: true } : h.bound(input));
    await h.render({ adminTestService: "主一堂" });
    assert.equal(h.timers.size, 1);
    const oldAttempts = h.syncCalls.filter(call => call.target.mode === "admin-test" && call.target.serviceType === "主一堂").length;
    await h.render({ adminTestService: "主二堂" });
    assert.equal(h.timers.size, 0);
    assert.equal(h.result.status?.binding?.serviceType, "主二堂");
    assert.equal(h.syncCalls.filter(call => call.target.mode === "admin-test" && call.target.serviceType === "主一堂").length, oldAttempts);
  } finally { await h.close(); }
});

test("React hook cancels a delayed preparation before OFF followed by a new ON", async () => {
  const oldConfig = deferred<string | null>();
  const h = await harness();
  try {
    let delayed = true;
    h.setConfig(async (_token, admin, rehearsal) => {
      if (delayed && !admin && !rehearsal) return oldConfig.promise;
      return "test-public-key";
    });
    await h.act(() => h.result.refresh());
    await h.act(() => h.result.onPreferenceChange(false));
    assert.equal(h.enabled, false);
    delayed = false;
    await h.act(() => h.result.onPreferenceChange(true));
    assert.equal(h.enabled, true);
    assert.equal(h.result.status?.state, "bound");
    const revokes = h.revokeCalls;
    await h.act(() => oldConfig.resolve(null));
    assert.equal(h.revokeCalls, revokes, "disposed preparation must not unsubscribe the new ON");
    assert.equal(h.result.status?.binding?.serviceType, "主二堂");
    assert.equal(h.prepareCalls, 1);
    assert.equal(h.subscribeCalls, 1);
  } finally { await h.close(); }
});

test("React hook respects another tab's OFF without publishing an opposing intent", async () => {
  const h = await harness();
  try {
    h.setSync(async () => ({ state: "error", message: "offline", action: "retry", retryable: true }));
    await h.act(() => h.result.refresh());
    assert.equal(h.timers.size, 1);
    const syncCount = h.syncCalls.length;
    await h.act(() => {
      client.writeReminderConsent(userId, false);
      h.window.dispatchEvent(new h.window.StorageEvent("storage", { key: "shekinah_background_reminder_consent_v1" }));
    });
    assert.equal(h.enabled, false);
    assert.equal(h.result.status?.state, "disabled");
    assert.equal(h.timers.size, 0);
    assert.equal(h.syncCalls.length, syncCount);
    assert.equal(client.hasGrantedReminderConsent(userId), false);
  } finally { await h.close(); }
});

test("React hook keeps formal check-in as target when an administrator views another hall", async () => {
  const h = await harness();
  try {
    await h.render({ serviceType: "主一堂", checkInId: "00000000-0000-4000-8000-000000000021", adminTestService: "主二堂" });
    assert.equal(h.syncCalls.at(-1)?.target.mode, "formal");
    assert.equal(h.result.status?.binding?.serviceType, "主一堂");
    await h.render({ adminTestService: "六晚崇" });
    assert.equal(h.syncCalls.at(-1)?.target.mode, "formal");
    assert.equal(h.result.status?.binding?.serviceType, "主一堂");
    assert.equal(h.revokeCalls, 0);
  } finally { await h.close(); }
});

test("React hook cannot resume an old admin test after formal expiry or rehearsal end", async () => {
  const h = await harness();
  try {
    await h.render({ serviceType: "主一堂", checkInId: "00000000-0000-4000-8000-000000000021", adminTestService: "" });
    assert.equal(h.syncCalls.at(-1)?.target.mode, "formal");
    await h.render({ serviceType: "", checkInId: "", adminTestService: "" });
    assert.equal(h.syncCalls.at(-1)?.target.mode, "none");
    await h.render({ rehearsalMode: true, rehearsalId: "00000000-0000-4000-8000-000000000031" });
    assert.equal(h.syncCalls.at(-1)?.target.mode, "rehearsal");
    await h.render({ rehearsalMode: false, rehearsalId: "", adminTestService: "" });
    assert.equal(h.syncCalls.at(-1)?.target.mode, "none");
    assert.equal(h.result.status?.state, "waiting");
  } finally { await h.close(); }
  const page = fs.readFileSync("app/page.tsx", "utf8");
  assert.match(page, /if \(!rehearsalMode\) return;[\s\S]*?setAdminReminderSelection\(\{ userId: "", serviceType: "" \}\)[\s\S]*?\}, \[rehearsalMode\]\)/);
  assert.match(page, /lastRestoredCheckInIdRef.current\) \{[\s\S]*?setCheckInId\(""\)/);
});

test("React hook never shows the previous account's binding or inherits its permission consent", async () => {
  const nextUser = "00000000-0000-4000-8000-000000000002";
  const waiting = deferred<string | null>();
  const h = await harness();
  try {
    assert.equal(h.result.status?.state, "bound");
    h.setConfig(async () => waiting.promise);
    await h.render({ userId: nextUser, accessToken: "next-test-token" });
    assert.equal(h.enabled, false);
    assert.notEqual(h.result.status?.state, "bound");
    assert.equal(h.syncCalls.filter(call => call.userId === nextUser).length, 0);
    await h.act(() => waiting.resolve("test-public-key"));
    await h.act(() => h.result.onPreferenceChange(true));
    assert.equal(h.enabled, true);
    assert.equal(h.syncCalls.at(-1)?.userId, nextUser);
    assert.equal(h.result.status?.state, "bound");
    assert.equal(client.hasGrantedReminderConsent(nextUser), true);
    assert.equal(client.hasGrantedReminderConsent(userId), false);
  } finally { await h.close(); }
});

test("React hook resets an old account's OFF guard before a different account explicitly enables reminders", async () => {
  const nextUser = "00000000-0000-4000-8000-000000000002";
  const h = await harness();
  try {
    await h.act(() => h.result.onPreferenceChange(false));
    assert.equal(h.enabled, false);
    await h.render({ userId: nextUser, accessToken: "next-test-token" });
    assert.equal(h.enabled, false);
    await h.act(() => h.result.onPreferenceChange(true));
    assert.equal(h.enabled, true);
    assert.equal(h.syncCalls.at(-1)?.userId, nextUser);
    assert.equal(h.result.status?.state, "bound");
  } finally { await h.close(); }
});

test("React hook displays a finished binding truthfully without extending its deadline", async () => {
  const h = await harness();
  try {
    const expiresAt = h.result.status?.binding?.expiresAt;
    assert.ok(expiresAt);
    await h.render({ now: Date.parse(expiresAt) + 1 });
    assert.equal(h.result.status?.state, "waiting");
    assert.equal(h.result.status?.message, "本堂背景提醒已結束，請重新檢查。");
    assert.equal(h.syncCalls.length, 1, "expiry display must not renew permission or change service");
  } finally { await h.close(); }
});
