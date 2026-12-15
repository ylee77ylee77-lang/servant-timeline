// Browser-only helpers. Never store the subscription endpoint, keys, or
// authentication token in localStorage. Only consent and non-secret operation
// nonces are persisted there.
import { isFcmPushEndpoint } from "./push-endpoints.ts";
import {
  bindingMatchesTarget, parseConfirmedReminderBinding,
  type ReminderTarget, type ConfirmedReminderBinding, type ReminderBindingAcknowledgement,
} from "./reminder-binding.ts";
const ROUTE = "/api/background-reminders/device";
const PREVIEW_ROUTE = "/api/background-reminders/preview";
const WORKER = "/background-reminder-sw.js";
const CONSENT_KEY = "shekinah_background_reminder_consent_v1";
const BINDING_INTENT_KEY = "shekinah_background_reminder_binding_intent_v1";
const AUTHORIZATION_INTENT_KEY = "shekinah_background_reminder_authorization_intent_v1";
type Consent = { userId: string; enabled: boolean; transport?: "push" | "foreground" };
export type PreparedReminder = { registration: ServiceWorkerRegistration; publicKey: Uint8Array<ArrayBuffer> };
export type DeviceSyncStatus = {
  message: string; action?: "authorize" | "retry";
  state?: "syncing" | "bound" | "error" | "disabled" | "waiting" | "preview";
  binding?: ConfirmedReminderBinding | null;
  retryable?: boolean;
};

let queue: Promise<unknown> = Promise.resolve();
let intentEpoch = 0;
let authorizationNonce: string | null = null;

/** Only a non-secret nonce is shared. Endpoints, subscription keys and tokens
 * remain in browser/OS storage and are never copied into localStorage.
 */
export function nextReminderIntent() {
  try {
    authorizationNonce = crypto.randomUUID();
    window.localStorage.setItem(AUTHORIZATION_INTENT_KEY, authorizationNonce);
    window.localStorage.removeItem(BINDING_INTENT_KEY);
  } catch { authorizationNonce = null; }
  return ++intentEpoch;
}

/** Storage-event listeners use this instead of publishing a competing nonce. */
export function invalidateLocalReminderIntent() { intentEpoch++; }

export function currentReminderIntent(epoch: number) {
  if (epoch !== intentEpoch) return false;
  if (!authorizationNonce) return true;
  try { return window.localStorage.getItem(AUTHORIZATION_INTENT_KEY) === authorizationNonce; }
  catch { return false; }
}

export function createReminderBindingIntent(userId: string): string {
  const intentId = crypto.randomUUID();
  window.localStorage.setItem(BINDING_INTENT_KEY, JSON.stringify({ userId, intentId }));
  if (!isCurrentReminderBindingIntent(userId, intentId)) throw new Error("Reminder intent unavailable");
  return intentId;
}

export function isCurrentReminderBindingIntent(userId: string, intentId: string) {
  try {
    const current = JSON.parse(window.localStorage.getItem(BINDING_INTENT_KEY) ?? "null");
    return current?.userId === userId && current.intentId === intentId;
  } catch { return false; }
}

export function isReminderIntentStorageEvent(key: string | null) {
  return key === null || key === CONSENT_KEY || key === BINDING_INTENT_KEY || key === AUTHORIZATION_INTENT_KEY;
}

export function isAppleMobile() {
  return typeof navigator !== "undefined" && (/iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
}

/** Initial rollout targets Chrome on Android, not all Android browsers. */
export function isAndroidChrome(userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent) {
  return /Android/i.test(userAgent) && /Chrome\//.test(userAgent)
    && !/SamsungBrowser\/|EdgA\/|OPR\/|Firefox\/|; wv\)/.test(userAgent);
}

export function isStandaloneReminderApp() {
  return typeof window !== "undefined" && (window.matchMedia("(display-mode: standalone)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true);
}

export function canUseBackgroundPush() {
  return typeof window !== "undefined" && window.isSecureContext
    && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export function readReminderConsent(): Consent | null {
  try {
    const raw = JSON.parse(window.localStorage.getItem(CONSENT_KEY) ?? "null");
    return raw && typeof raw.userId === "string" && typeof raw.enabled === "boolean" ? raw : null;
  } catch { return null; }
}

export function writeReminderConsent(userId: string, enabled: boolean, transport?: "push" | "foreground") {
  try {
    window.localStorage.setItem(CONSENT_KEY, JSON.stringify({ userId, enabled, ...(enabled && transport ? { transport } : {}) }));
    return true;
  } catch { return false; }
}

export function hasReminderConsent(userId: string) {
  const consent = readReminderConsent();
  return consent?.userId === userId && consent.enabled;
}

/** A legacy preference alone is not consent. Check this account and OS permission. */
export function mayRestoreVibrationPreference(saved: unknown, consent: Consent | null, userId: string, permission: NotificationPermission | undefined) {
  return saved === true && consent?.userId === userId && consent.enabled === true && permission === "granted";
}

export function notificationPermission(): NotificationPermission | undefined {
  return typeof Notification === "undefined" ? undefined : Notification.permission;
}

export function hasGrantedReminderConsent(userId: string) {
  return mayRestoreVibrationPreference(true, readReminderConsent(), userId, notificationPermission());
}

export function hasPushReminderConsent(userId: string) {
  const consent = readReminderConsent();
  return consent?.userId === userId && consent.enabled === true && consent.transport === "push";
}

/** A push-consented device uses the single server task notification route
 * in every visibility state, even if registration or delivery is delayed.
 * Never fall back per task: a delayed push could otherwise vibrate twice.
 */
export function mayUseLocalTaskVibration(consent: Consent | null, userId: string, permission: NotificationPermission | undefined) {
  return mayRestoreVibrationPreference(true, consent, userId, permission)
    && consent?.transport !== "push";
}

export function allowsLocalTaskVibration(userId: string) {
  return mayUseLocalTaskVibration(readReminderConsent(), userId, notificationPermission());
}

export function restoreVibrationPreference(saved: unknown, userId: string) {
  return mayRestoreVibrationPreference(saved, readReminderConsent(), userId, notificationPermission());
}

/** Foreground-only fallback for devices without an enabled background path.
 * Call directly from the switch, never from an effect or network continuation.
 */
export function requestForegroundReminderPermission(): Promise<NotificationPermission> {
  return typeof Notification !== "undefined" && typeof Notification.requestPermission === "function"
    ? Notification.requestPermission() : Promise.resolve("denied");
}

function clearReminderConsent() {
  try { window.localStorage.removeItem(CONSENT_KEY); } catch { /* best effort */ }
}

function serial<T>(job: () => Promise<T>): Promise<T> {
  // Browser-wide lock where available; also serialize operations in this page.
  const run = async (): Promise<T> => {
    if (typeof navigator !== "undefined" && navigator.locks) {
      // The DOM declaration can infer a nested promise; await flattens the
      // browser's actual result while retaining the lock until job settles.
      return await navigator.locks.request("shekinah-background-reminder-device", job);
    }
    return await job();
  };
  const result = queue.then(run, run);
  queue = result.then(() => undefined, () => undefined);
  return result;
}

function ourWorker(registration: ServiceWorkerRegistration | undefined) {
  if (!registration) return false;
  return [registration.active, registration.waiting, registration.installing].some(worker => {
    if (!worker) return false;
    const url = new URL(worker.scriptURL);
    return url.origin === location.origin && url.pathname === WORKER;
  });
}

async function existingRegistration() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return registration && ourWorker(registration) ? registration : null;
}

function decodePublicKey(key: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]{87}$/.test(key)) throw new Error("Invalid key");
  const data = atob(key.replace(/-/g, "+").replace(/_/g, "/") + "=");
  const result = Uint8Array.from(data, c => c.charCodeAt(0));
  if (result.length !== 65 || result[0] !== 4) throw new Error("Invalid key");
  return result;
}

async function fetchDevice(accessToken: string, body?: object, adminTest = false, rehearsal = false): Promise<Response> {
  const query = new URLSearchParams();
  if (rehearsal) query.set("rehearsal", "1");
  else if (adminTest) query.set("adminTest", "1");
  if (!body && isAndroidChrome()) query.set("platform", "android");
  return fetch(ROUTE + (query.size ? "?" + query.toString() : ""), {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + accessToken, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: "no-store", signal: AbortSignal.timeout(8_000),
  });
}

export async function getBackgroundDeviceConfig(accessToken: string, adminTest = false, rehearsal = false): Promise<string | null> {
  const response = await fetchDevice(accessToken, undefined, adminTest, rehearsal);
  if (!response.ok) throw new Error("Config unavailable");
  const data = await response.json();
  if (data?.enabled === false && data.publicKey === null) return null;
  if (data?.enabled === true && typeof data.publicKey === "string" && data.publicKey.length > 0) return data.publicKey;
  // A malformed successful response is also unknown, never rollout OFF.
  throw new Error("Config incomplete");
}

export async function getBackgroundPreviewConfig(accessToken: string): Promise<string | null> {
  const response = await fetch(PREVIEW_ROUTE, {
    headers: { Authorization: "Bearer " + accessToken },
    cache: "no-store", signal: AbortSignal.timeout(8_000),
  });
  if (response.status === 404 || response.status === 403) return null;
  if (!response.ok) throw new Error("Preview configuration unavailable");
  const data = await response.json();
  return data.enabled === true && typeof data.publicKey === "string" ? data.publicKey : null;
}

export async function startBackgroundPreviewTest(prepared: PreparedReminder, accessToken: string, userId: string) {
  if (!hasReminderConsent(userId) || Notification.permission !== "granted") throw new Error("請先允許通知。");
  const sub = await prepared.registration.pushManager.getSubscription();
  if (!sub || !hasReminderConsent(userId)) throw new Error("請先開啟震動提醒及允許通知。");
  const response = await fetch(PREVIEW_ROUTE, {
    method: "POST", headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
    body: JSON.stringify({ vibrationEnabled: true, subscription: sub.toJSON() }),
    cache: "no-store", signal: AbortSignal.timeout(8_000),
  });
  if (response.status === 429) throw new Error("本輪測試尚未結束，請稍後再試。");
  if (response.status !== 202) throw new Error("尚未確認測試啟動，請重新檢查。");
}

async function unsubscribe(subscription: PushSubscription) {
  try { return await subscription.unsubscribe(); } catch { return false; }
}

export async function prepareBackgroundDevice(publicKey: string, userId: string, isCurrent?: () => boolean): Promise<PreparedReminder> {
  const assertCurrent = () => { if (isCurrent && !isCurrent()) throw new Error("Preparation superseded"); };
  assertCurrent();
  const key = decodePublicKey(publicKey);
  const before = await navigator.serviceWorker.getRegistration("/");
  assertCurrent();
  // Never replace an unrelated service worker.
  if (before && !ourWorker(before)) throw new Error("Existing worker");
  await navigator.serviceWorker.register(WORKER, { scope: "/" });
  assertCurrent();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Worker not ready")), 10_000); }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
  assertCurrent();
  if (!ourWorker(registration)) throw new Error("Unexpected worker");
  const current = await registration.pushManager.getSubscription();
  // An old account's async preparation must not unsubscribe the new account
  // after a switch, OFF, or another tab superseded its intent.
  assertCurrent();
  const consent = readReminderConsent();
  // Shared or switched accounts must never reuse a previous owner's subscription.
  if (current && consent?.userId !== userId) {
    if (!await unsubscribe(current)) throw new Error("Previous subscription cannot be removed");
  }
  return { registration, publicKey: key };
}

/** Must be called directly from the actual switch or authorization button.
 * Do not put an await, timer, effect, or network config fetch ahead of subscribe.
 */
export function isExpectedAndroidSubscription(sub: PushSubscription | null) {
  return sub !== null && isFcmPushEndpoint(sub.endpoint);
}

export function subscribeFromGesture(prepared: PreparedReminder) {
  return prepared.registration.pushManager.subscribe({
    userVisibleOnly: true, applicationServerKey: prepared.publicKey,
  });
}

async function stopServerBinding(accessToken: string, sub: PushSubscription, isCurrent: () => boolean): Promise<boolean> {
  const intentId = crypto.randomUUID();
  const subscription = sub.toJSON();
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!isCurrent()) return false;
    const stateResponse = await fetchDevice(accessToken, { action: "binding-state", subscription });
    if (!stateResponse.ok || !isCurrent()) return false;
    const state = await stateResponse.json() as { revision?: unknown };
    if (!isRevision(state.revision) || !isCurrent()) return false;
    const expectedRevision = state.revision;
    const response = await fetchDevice(accessToken, {
      action: "sync-binding", expectedRevision, intentId, target: { mode: "none" }, subscription,
    });
    if (!isCurrent()) return false;
    const data: unknown = await response.json().catch(() => null);
    const result = data && typeof data === "object" ? data as Record<string, unknown> : null;
    if (response.status === 409 && result?.outcome === "conflict" && isRevision(result.revision)) continue;
    const ack = readAcknowledgement(data, intentId, expectedRevision);
    return response.ok && ack?.outcome === "disabled" && !ack.enabled && ack.binding === null;
  }
  return false;
}

export async function revokeBackgroundDevice(accessToken: string, isCurrent: () => boolean = () => true): Promise<boolean> {
  return serial(async () => {
    try {
      if (!isCurrent()) return false;
      const registration = await existingRegistration();
      if (!isCurrent()) return false;
      const sub = await registration?.pushManager.getSubscription();
      if (!isCurrent()) return false;
      if (!sub) return true;
      // Revoke both the server-side binding and the browser subscription.
      // Either confirmed operation prevents future sends to this subscription.
      // A versioned OFF also creates a tombstone BEFORE the first registration,
      // fencing a timed-out initial POST that has not reached the database yet.
      const [server, local] = await Promise.all([
        stopServerBinding(accessToken, sub, isCurrent).catch(() => false),
        unsubscribe(sub),
      ]);
      return server || local;
    } catch { return false; }
  });
}

export async function stopBackgroundRemindersOnSignOut(accessToken: string | undefined) {
  const epoch = nextReminderIntent();
  const consent = readReminderConsent();
  clearReminderConsent();
  if (!consent && !isAppleMobile() && !isAndroidChrome()) return true;
  if (!accessToken) return false;
  // Do not make the original sign-out flow wait indefinitely for a browser
  // worker or Web Lock. Successful Auth sign-out separately invalidates the
  // server-side session binding even when local revocation times out.
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    revokeBackgroundDevice(accessToken, () => currentReminderIntent(epoch)),
    new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 8_000); }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

const synchronizing = (): DeviceSyncStatus => ({ state: "syncing", message: "背景提醒同步中…", binding: null });
const syncFailure = (message: string, retryable = true): DeviceSyncStatus => ({
  state: "error", message, action: "retry", binding: null, retryable,
});

function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function readAcknowledgement(data: unknown, intentId: string, expectedRevision: number): ReminderBindingAcknowledgement | null {
  if (!data || typeof data !== "object") return null;
  const ack = data as Record<string, unknown>;
  if (!isRevision(ack.revision) || ack.intentId !== intentId || typeof ack.enabled !== "boolean"
      || !["bound", "disabled", "blocked", "conflict", "denied"].includes(String(ack.outcome))) return null;
  // A lost successful response may be retried with the same intent after the
  // next state read already observed its revision. That retry is idempotent.
  if (ack.outcome !== "conflict" && ack.outcome !== "denied"
      && (ack.revision === 0 || (ack.revision !== expectedRevision && ack.revision !== expectedRevision + 1))) return null;
  const binding = ack.binding === null ? null : parseConfirmedReminderBinding(ack.binding);
  if (ack.binding !== null && !binding) return null;
  if ((ack.outcome === "bound") !== (ack.enabled === true && binding !== null)) {
    if (ack.outcome !== "conflict" && ack.outcome !== "denied") return null;
  }
  if ((ack.outcome === "disabled" || ack.outcome === "blocked") && (ack.enabled || binding !== null)) return null;
  return { outcome: ack.outcome as ReminderBindingAcknowledgement["outcome"], enabled: ack.enabled,
    revision: ack.revision, intentId, binding };
}

function confirmedStatus(binding: ConfirmedReminderBinding): DeviceSyncStatus {
  const message = binding.mode === "admin-test"
    ? binding.serviceType + "｜管理員震動測試已啟用，鎖屏也可收到任務通知。"
    : binding.mode === "rehearsal"
    ? binding.serviceType + "｜演練背景提醒已啟用；震動依手機設定。"
    : binding.serviceType + "｜背景提醒已啟用；震動依手機設定。";
  return { state: "bound", message, binding, retryable: false };
}

export async function syncBackgroundDevice(input: {
  prepared: PreparedReminder; accessToken: string; userId: string;
  enabled: boolean; target: ReminderTarget; intentId?: string; isCurrent?: () => boolean;
  previewMode?: boolean;
  formalEnabled?: boolean; adminTestEnabled?: boolean; rehearsalEnabled?: boolean;
}): Promise<DeviceSyncStatus> {
  if (input.isCurrent && !input.isCurrent()) return synchronizing();
  if (!input.enabled) {
    const epoch = nextReminderIntent();
    const stopped = await revokeBackgroundDevice(input.accessToken,
      () => currentReminderIntent(epoch) && (!input.isCurrent || input.isCurrent()));
    return stopped ? { state: "disabled", message: "背景震動提醒已關閉。", binding: null }
      : syncFailure("尚未確認停止背景提醒，請重新連線後重試；也可在手機設定關閉通知。", false);
  }

  let intentId: string;
  try { intentId = input.intentId ?? createReminderBindingIntent(input.userId); }
  catch { return syncFailure("無法儲存通知同步狀態，請重新開啟系統。", false); }
  const current = () => (!input.isCurrent || input.isCurrent())
    && isCurrentReminderBindingIntent(input.userId, intentId) && hasGrantedReminderConsent(input.userId);

  return serial(async () => {
    if (input.isCurrent && !input.isCurrent()) return synchronizing();
    if (notificationPermission() === "denied") {
      return { state: "error", message: "請在手機設定允許招待服事系統的通知。", action: "authorize", binding: null };
    }
    if (!hasReminderConsent(input.userId)) {
      return { state: "waiting", message: "允許系統通知後，鎖屏也能收到任務震動提醒。", action: "authorize", binding: null };
    }
    if (!current()) return synchronizing();
    const sub = await input.prepared.registration.pushManager.getSubscription();
    if (!current()) return synchronizing();
    if (!sub || notificationPermission() !== "granted" || (isAndroidChrome() && !isExpectedAndroidSubscription(sub))) {
      return { state: "waiting", message: "請重新開啟震動提醒。", action: "authorize", binding: null };
    }
    if (input.previewMode) return { state: "preview", message: "測試模式｜已允許通知，可開始三個模擬任務。", binding: null };

    // A known-disabled rollout stops an old binding, without choosing a
    // different reminder mode. Unknown/failed configuration is handled by the
    // hook and must never be represented as false here.
    const unavailable = (input.target.mode === "formal" && input.formalEnabled === false)
      || (input.target.mode === "admin-test" && input.adminTestEnabled === false)
      || (input.target.mode === "rehearsal" && input.rehearsalEnabled === false);
    const target: ReminderTarget = unavailable ? { mode: "none" } : input.target;
    const subscription = sub.toJSON();
    try {
      // A fresh read and an atomic compare-and-swap give each request a fixed
      // revision. A timed-out older POST cannot commit over a newer binding.
      // One conflict reconciliation is enough; the hook owns bounded retries.
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!current()) return synchronizing();
        const stateResponse = await fetchDevice(input.accessToken, { action: "binding-state", subscription });
        if (!current()) return synchronizing();
        if (!stateResponse.ok) {
          return syncFailure(stateResponse.status === 401
            ? "登入階段已失效，請重新登入後開啟提醒。" : "尚未確認目前通知綁定，請重試。", stateResponse.status >= 500 || stateResponse.status === 429);
        }
        const state = await stateResponse.json() as { revision?: unknown };
        if (!isRevision(state.revision)) return syncFailure("通知綁定回應不完整，請重新檢查。", false);
        const expectedRevision = state.revision;
        if (!current()) return synchronizing();
        const response = await fetchDevice(input.accessToken, {
          action: "sync-binding", expectedRevision, intentId, target, subscription,
        });
        if (!current()) return synchronizing();
        const data: unknown = await response.json().catch(() => null);
        const conflict = data && typeof data === "object" ? data as Record<string, unknown> : null;
        // A conflict describes someone else's current revision, not an
        // acknowledgement of this intent. Its intentId may differ or be null.
        if (response.status === 409 && conflict?.outcome === "conflict" && isRevision(conflict.revision)) {
          if (attempt === 0) continue;
          return syncFailure("通知設定正在更新，請稍後重新檢查。");
        }
        const ack = readAcknowledgement(data, intentId, expectedRevision);
        if (response.status === 409 && ack?.outcome === "blocked") {
          // The transaction confirmed that the old binding has stopped. It
          // never falls back from formal registration into administrator test.
          return syncFailure(target.mode === "formal"
            ? "目前沒有可啟用的有效報到，舊堂次提醒已停止。請確認堂次及服事時間。"
            : target.mode === "rehearsal"
            ? "目前無法啟用演練提醒，舊提醒已停止。請確認演練報到狀態。"
            : "目前無法啟用管理員測試，舊堂次提醒已停止。請確認堂次及正式報到狀態。", false);
        }
        if (!response.ok) return syncFailure(response.status === 401
          ? "登入階段已失效，請重新登入後開啟提醒。" : "尚未完成背景提醒同步，請重試。", response.status >= 500 || response.status === 429);
        if (!ack) return syncFailure("通知綁定回應不完整，請重新檢查。", false);
        if (target.mode === "none" && ack.outcome === "disabled" && !ack.enabled && ack.binding === null) {
          return unavailable
            ? syncFailure("此模式尚未開放任務通知，舊提醒已停止。", false)
            : { state: "waiting", message: "已允許通知，完成報到或選擇堂次後啟用背景提醒。", binding: null, retryable: false };
        }
        if (ack.outcome !== "bound" || !ack.enabled || !bindingMatchesTarget(target, ack.binding)) {
          return syncFailure("通知堂次尚未確認一致，請重新檢查。", false);
        }
        return confirmedStatus(ack.binding!);
      }
      return syncFailure("通知設定正在更新，請稍後重新檢查。");
    } catch {
      return current() ? syncFailure("尚未完成背景提醒同步，請重新連線後重試。") : synchronizing();
    }
  });
}
