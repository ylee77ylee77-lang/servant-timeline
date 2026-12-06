import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { nextReminderIntent, currentReminderIntent, mayRestoreVibrationPreference, mayUseLocalTaskVibration, isAndroidChrome } from "../lib/notifications/background-device-client.ts";

test("switch-off and sign-out invalidate pending authorization", () => {
  const first = nextReminderIntent();
  assert.equal(currentReminderIntent(first), true);
  const second = nextReminderIntent();
  assert.equal(currentReminderIntent(first), false);
  assert.equal(currentReminderIntent(second), true);
});

test("formal root PWA is separate from the test PWA and prompts only on direct user action", () => {
  const manifest = JSON.parse(fs.readFileSync("public/service-app.webmanifest", "utf8"));
  assert.equal(manifest.id, "/");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.display, "standalone");
  const client = fs.readFileSync("lib/notifications/background-device-client.ts", "utf8");
  const hook = fs.readFileSync("components/notification/useBackgroundReminders.ts", "utf8");
  const page = fs.readFileSync("app/page.tsx", "utf8");
  const auth = fs.readFileSync("components/auth/AuthProvider.tsx", "utf8");
  assert.match(client, /if \(before && !ourWorker\(before\)\)/);
  assert.match(client, /return prepared\.registration\.pushManager\.subscribe\(/);
  assert.match(client, /if \(!hasReminderConsent\(input\.userId\)\)/);
  assert.match(hook, /const authorize = useCallback\(\(\) =>/);
  assert.match(hook, /request = subscribeFromGesture\(prepared\)/);
  assert.match(page, /backgroundReminder\.onPreferenceChange\(patch\.vibrationReminderEnabled\)/);
  assert.match(page, /serviceType: checkinStatus !== "not_checked_in" && checkInId \? checkedInService : ""/);
  assert.match(auth, /stopBackgroundRemindersOnSignOut\(session\?\.access_token\)/);
  assert.doesNotMatch(client, /localStorage\.setItem\([^,]+,\s*(?:sub|.*endpoint|.*accessToken)/);
  assert.doesNotMatch(hook, /Notification\.requestPermission/);
});

test("saved vibration preferences require same-account consent and granted OS permission", () => {
  const consent = { userId: "owner", enabled: true };
  assert.equal(mayRestoreVibrationPreference(undefined, consent, "owner", "granted"), false);
  assert.equal(mayRestoreVibrationPreference(false, consent, "owner", "granted"), false);
  assert.equal(mayRestoreVibrationPreference(true, null, "owner", "granted"), false);
  assert.equal(mayRestoreVibrationPreference(true, consent, "other", "granted"), false);
  assert.equal(mayRestoreVibrationPreference(true, { ...consent, enabled: false }, "owner", "granted"), false);
  for (const permission of ["default", "denied", undefined] as const) {
    assert.equal(mayRestoreVibrationPreference(true, consent, "owner", permission), false);
  }
  assert.equal(mayRestoreVibrationPreference(true, consent, "owner", "granted"), true);
});

test("the one switch commits ON only after permission and persisted consent", () => {
  const page = fs.readFileSync("app/page.tsx", "utf8");
  const hook = fs.readFileSync("components/notification/useBackgroundReminders.ts", "utf8");
  const ui = fs.readFileSync("components/profile/PersonalPreferencesCards.tsx", "utf8");
  assert.match(page, /vibrationReminderEnabled: false,/);
  assert.match(page, /restoreVibrationPreference\(parsed\.vibrationReminderEnabled, session\.user\.id\)/);
  const authorize = hook.slice(hook.indexOf("const authorize = useCallback"), hook.indexOf("const onPreferenceChange"));
  const granted = authorize.indexOf('notificationPermission() !== "granted"');
  const consent = authorize.indexOf('writeReminderConsent(userId, true, usePush ? "push" : "foreground")');
  const enable = authorize.indexOf("onEnabledChange(true)");
  assert.ok(granted >= 0 && consent > granted && enable > consent);
  assert.match(authorize, /currentReminderIntent\(epoch\)/);
  assert.match(authorize, /未允許通知，震動提醒未開啟/);
  assert.match(ui, /disabled=\{backgroundVibrationPending\}/);
  assert.doesNotMatch(ui, /啟用背景通知|onAuthorizeBackgroundVibration/);
  assert.match(hook, /!hasGrantedReminderConsent\(userId\)/);
  assert.match(hook, /onEnabledChange\(false\)/);
});

test("authorization cannot race preparation or an in-flight unsubscribe", () => {
  const hook = fs.readFileSync("components/notification/useBackgroundReminders.ts", "utf8");
  const authorize = hook.slice(hook.indexOf("const authorize = useCallback"), hook.indexOf("const onPreferenceChange"));
  assert.match(authorize, /authorizationPending\.current \|\| stopInFlight\.current/);
  assert.match(authorize, /preparationInFlight\.current \|\| !featureEnabled/);
  assert.match(authorize, /android && !androidConfigKnown\.current/);
  assert.match(authorize, /if \(stopFailed\.current\)/);
  assert.match(hook, /authorizationPending: pending \|\| stopping/);
  assert.match(hook, /if \(!loaded \|\| enabled\) return;/);
  assert.match(hook, /if \(disposed \|\| authorizationPending\.current \|\| stopInFlight\.current\) return;/);
  assert.match(hook, /if \(stopFailed\.current\) turnOff\(\)/);
  assert.match(hook, /stopInFlight\.current = false/);
});

test("one transport per consent: Android push never also invokes a foreground task vibration", () => {
  const consent = { userId: "owner", enabled: true };
  assert.equal(mayUseLocalTaskVibration(consent, "owner", "granted"), true);
  assert.equal(mayUseLocalTaskVibration({ ...consent, transport: "foreground" }, "owner", "granted"), true);
  assert.equal(mayUseLocalTaskVibration({ ...consent, transport: "push" }, "owner", "granted"), false);
  assert.equal(mayUseLocalTaskVibration(consent, "other", "granted"), false);
  assert.equal(mayUseLocalTaskVibration(consent, "owner", "denied"), false);
  assert.equal(mayUseLocalTaskVibration(null, "owner", "granted"), false);
  const page = fs.readFileSync("app/page.tsx", "utf8");
  assert.match(page, /if \(isAppleMobile\(\) \|\| allowsLocalTaskVibration\(session\.user\.id\)\) \{/);
  assert.match(page, /if \(!allowsLocalTaskVibration\(session\.user\.id\)\) return;\s*for \(const block of dueRehearsalVibrationBlocks/);
  const hook = fs.readFileSync("components/notification/useBackgroundReminders.ts", "utf8");
  assert.match(hook, /if \(isAndroidChrome\(\) && !hasPushReminderConsent\(userId\)\) return;/);
  assert.match(hook, /android && usePush && !isExpectedAndroidSubscription\(sub\)/);
});

test("initial rollout recognizes Android Chrome but not iPhone, desktop or embedded Android WebView", () => {
  assert.equal(isAndroidChrome("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/145.0.0.0 Mobile Safari/537.36"), true);
  for (const ua of ["Chrome/145.0.0.0", "iPhone CriOS/145.0", "Android Chrome/145.0 SamsungBrowser/30.0", "Android Chrome/145.0 EdgA/145.0", "Android 15; wv) Chrome/145.0", "Android Firefox/145.0"]) {
    assert.equal(isAndroidChrome(ua), false);
  }
});
