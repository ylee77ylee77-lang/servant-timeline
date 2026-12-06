"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  isAppleMobile, isAndroidChrome, isStandaloneReminderApp, canUseBackgroundPush,
  getBackgroundDeviceConfig, getBackgroundPreviewConfig, startBackgroundPreviewTest,
  prepareBackgroundDevice, subscribeFromGesture,
  readReminderConsent, writeReminderConsent, nextReminderIntent, currentReminderIntent,
  hasGrantedReminderConsent, hasPushReminderConsent, notificationPermission, requestForegroundReminderPermission, isExpectedAndroidSubscription,
  revokeBackgroundDevice, syncBackgroundDevice,
  type PreparedReminder, type DeviceSyncStatus,
} from "@/lib/notifications/background-device-client";

type Input = {
  accessToken: string; userId: string; loaded: boolean; enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  serviceType: string; checkInId: string; allowPreview?: boolean; adminTestService?: string;
  allowRehearsal?: boolean; rehearsalMode?: boolean; rehearsalId?: string;
};

export function useBackgroundReminders({ accessToken, userId, loaded, enabled, onEnabledChange, serviceType, checkInId, allowPreview = false, adminTestService = "", allowRehearsal = false, rehearsalMode = false, rehearsalId = "" }: Input) {
  const [featureEnabled, setFeatureEnabled] = useState(false);
  const [formalEnabled, setFormalEnabled] = useState(false);
  const [adminTestEnabled, setAdminTestEnabled] = useState(false);
  const [rehearsalEnabled, setRehearsalEnabled] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const [testPending, setTestPending] = useState(false);
  const [testMessage, setTestMessage] = useState("");
  const testInFlight = useRef(false);
  const [prepared, setPrepared] = useState<PreparedReminder | null>(null);
  const [status, setStatus] = useState<DeviceSyncStatus | null>(null);
  const [revision, setRevision] = useState(0);
  const authorizationPending = useRef(false);
  const preparationInFlight = useRef(false);
  const androidConfigKnown = useRef(false);
  const stopInFlight = useRef(false);
  const stopFailed = useRef(false);
  const [pending, setPending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  const turnOff = useCallback((message = "震動提醒已關閉。") => {
    if (stopInFlight.current) return;
    const epoch = nextReminderIntent();
    const hadConsent = readReminderConsent()?.userId === userId;
    writeReminderConsent(userId, false);
    onEnabledChange(false);
    setTestMessage("");
    setStatus({ message });
    if (!isAppleMobile() && !isAndroidChrome() && !hadConsent && !stopFailed.current) return;
    stopInFlight.current = true;
    const retrying = stopFailed.current;
    stopFailed.current = false;
    setStopping(true);
    void revokeBackgroundDevice(accessToken).catch(() => false).then(stopped => {
      if (!currentReminderIntent(epoch)) return;
      stopFailed.current = !stopped;
      if (!stopped) setStatus({
        message: "尚未確認停止通知，請重新檢查。", action: "retry",
      });
      else if (retrying) refresh();
    }).finally(() => {
      stopInFlight.current = false;
      setStopping(false);
    });
  }, [userId, accessToken, onEnabledChange, refresh]);

  const retry = useCallback(() => {
    if (stopFailed.current) turnOff();
    else refresh();
  }, [turnOff, refresh]);

  // A legacy saved OFF preference may still have consent from an older version.
  // Clean that up even when the push feature is disabled or unavailable.
  useEffect(() => {
    if (!loaded || enabled) return;
    let disposed = false;
    void Promise.resolve().then(() => {
      const consent = readReminderConsent();
      if (disposed || authorizationPending.current || consent?.userId !== userId || !consent.enabled) return;
      turnOff(notificationPermission() === "granted"
        ? "震動提醒已關閉。" : "未允許通知，請檢查手機通知設定。");
    });
    return () => { disposed = true; };
  }, [loaded, enabled, userId, turnOff]);

  // Refresh after an OS notification setting change, on both platforms.
  useEffect(() => {
    const onVisible = () => {
      if (document.hidden || authorizationPending.current || stopInFlight.current) return;
      if (loaded && enabled && !hasGrantedReminderConsent(userId)) {
        turnOff("未允許通知，請檢查手機通知設定。");
        return;
      }
      if (stopFailed.current) turnOff();
      else if (!preparationInFlight.current) refresh();
    };
    window.addEventListener("online", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("pageshow", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("pageshow", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loaded, enabled, userId, turnOff, refresh]);

  useEffect(() => {
    const apple = isAppleMobile();
    const android = isAndroidChrome() && canUseBackgroundPush();
    if (!apple && !android) return;
    let disposed = false;
    preparationInFlight.current = true;
    if (android) androidConfigKnown.current = false;
    async function prepare() {
      try {
        const formalKey = await getBackgroundDeviceConfig(accessToken);
        // A transient Android configuration failure is not a disabled rollout.
        // Keep the existing consent and show retry instead of revoking it.
        const onOptionalConfigError = (error: unknown) => {
          if (android) throw error;
          return null;
        };
        const adminTestKey = allowPreview ? await getBackgroundDeviceConfig(accessToken, true).catch(onOptionalConfigError) : null;
        const rehearsalKey = allowRehearsal ? await getBackgroundDeviceConfig(accessToken, false, true).catch(onOptionalConfigError) : null;
        const previewKey = !formalKey && allowPreview && apple && !adminTestKey && !rehearsalKey ? await getBackgroundPreviewConfig(accessToken) : null;
        const key = formalKey ?? adminTestKey ?? rehearsalKey ?? previewKey;
        if (disposed) return;
        setPreviewMode(Boolean(previewKey));
        setFormalEnabled(Boolean(formalKey));
        setAdminTestEnabled(Boolean(adminTestKey));
        setRehearsalEnabled(Boolean(rehearsalKey));
        setFeatureEnabled(Boolean(key));
        if (!key) {
          setPrepared(null);
          if (android) {
            if (authorizationPending.current || stopInFlight.current) return;
            // Revoke a previously opted-in push path before allowing a
            // foreground-only selection. Never silently convert consent.
            if (hasPushReminderConsent(userId)) {
              androidConfigKnown.current = true;
              turnOff("背景通知尚未開放，請重新開啟震動提醒。");
              return;
            }
            const stopped = await revokeBackgroundDevice(accessToken);
            if (disposed || authorizationPending.current || stopInFlight.current) return;
            if (!stopped) {
              stopFailed.current = true;
              setStatus({ message: "尚未確認停止通知，請重新檢查。", action: "retry" });
              return;
            }
            androidConfigKnown.current = true;
            setStatus({ message: "任務到點震動（僅前景）。" });
          } else if (!stopFailed.current && !stopInFlight.current) setStatus({ message: "此環境尚未開放任務通知。" });
          return;
        }
        if ((apple && !isStandaloneReminderApp()) || !canUseBackgroundPush()) {
          setPrepared(null);
          setStatus({ message: "請加入 iPhone 主畫面，從圖示開啟系統後允許通知。" });
          return;
        }
        if (authorizationPending.current || stopInFlight.current) return;
        const device = await prepareBackgroundDevice(key, userId);
        if (disposed || authorizationPending.current || stopInFlight.current) return;
        // Clear stale subscriptions before exposing the switch's prepared device.
        const granted = hasGrantedReminderConsent(userId);
        if (!granted || (android && !hasPushReminderConsent(userId))) {
          if (!granted && readReminderConsent()?.userId === userId) writeReminderConsent(userId, false);
          const stopped = await revokeBackgroundDevice(accessToken);
          if (disposed || authorizationPending.current || stopInFlight.current) return;
          if (!stopped) {
            setPrepared(null);
            stopFailed.current = true;
            setStatus({ message: "尚未確認停止通知，請重新檢查。", action: "retry" });
            return;
          }
        }
        setPrepared(device);
        if (android) {
          androidConfigKnown.current = true;
          if (granted && !hasPushReminderConsent(userId)) {
            setStatus({ message: "目前僅前景震動；重新開啟可啟用背景通知。" });
          } else if (!granted) {
            setStatus({ message: "允許通知後，鎖屏也能收到提醒。" });
          }
        }
      } catch {
        if (!disposed) {
          setPrepared(null);
          setStatus({ message: "通知尚未就緒，請重新檢查。", action: "retry" });
        }
      } finally {
        if (!disposed) preparationInFlight.current = false;
      }
    }
    void prepare();
    return () => {
      disposed = true;
      preparationInFlight.current = false;
    };
  }, [accessToken, userId, revision, refresh, allowPreview, allowRehearsal, turnOff]);

  useEffect(() => {
    if (!featureEnabled || !prepared || !loaded || !enabled) return;
    if (isAndroidChrome() && !hasPushReminderConsent(userId)) return;
    let disposed = false;
    void syncBackgroundDevice({ prepared, accessToken, userId, enabled, serviceType, checkInId, previewMode, formalEnabled, adminTestEnabled, adminTestService, rehearsalEnabled, rehearsalMode, rehearsalId, isCurrent: () => !disposed })
      .then(result => {
        if (disposed || authorizationPending.current) return;
        if (!hasGrantedReminderConsent(userId) || result.action === "authorize") {
          turnOff("通知未啟用，請重新開啟震動提醒。");
        } else setStatus(result);
      })
      .catch(() => { if (!disposed) setStatus({ message: enabled
        ? "尚未完成背景提醒同步，請重試。" : "尚未確認停止背景提醒，請重試。", action: "retry" }); });
    return () => { disposed = true; };
  }, [featureEnabled, prepared, accessToken, userId, loaded, enabled, serviceType, checkInId, previewMode, formalEnabled, adminTestEnabled, adminTestService, rehearsalEnabled, rehearsalMode, rehearsalId, turnOff]);

  const authorize = useCallback(() => {
    if (!loaded || authorizationPending.current || stopInFlight.current) return;
    if (stopFailed.current) {
      setStatus({ message: "尚未確認停止通知，請重新檢查。", action: "retry" });
      return;
    }
    const apple = isAppleMobile();
    const android = isAndroidChrome() && canUseBackgroundPush();
    const usePush = apple || (android && featureEnabled);
    if (apple && !isStandaloneReminderApp()) {
      setStatus({ message: "請從主畫面 App 開啟。" });
      return;
    }
    if (notificationPermission() === "denied") {
      turnOff("未允許通知，請檢查手機通知設定。");
      return;
    }
    if ((android && !androidConfigKnown.current)
        || (usePush && (preparationInFlight.current || !featureEnabled || !prepared || !canUseBackgroundPush()))) {
      setStatus({ message: "通知尚未就緒，請重新檢查。", action: "retry" });
      return;
    }
    if (!usePush && (typeof navigator.vibrate !== "function" || notificationPermission() === undefined)) {
      setStatus({ message: "此裝置不支援震動提醒。" });
      return;
    }
    const epoch = nextReminderIntent();
    authorizationPending.current = true;
    setPending(true);
    setStatus({ message: "等待通知授權…" });
    let request: Promise<PushSubscription | null>;
    try {
      // Call the browser API synchronously from this user gesture.
      if (usePush && prepared) request = subscribeFromGesture(prepared);
      else request = requestForegroundReminderPermission().then(() => null);
    } catch {
      authorizationPending.current = false;
      setPending(false);
      turnOff("無法啟用通知，請再試一次。");
      return;
    }
    void request.then(async sub => {
      if (!currentReminderIntent(epoch)) {
        // Sign-out or switch-off invalidated this pending gesture.
        if (sub) await sub.unsubscribe().catch(() => false);
        return;
      }
      if (notificationPermission() !== "granted") {
        if (sub) await sub.unsubscribe().catch(() => false);
        turnOff("未允許通知，震動提醒未開啟。");
        return;
      }
      if (android && usePush && !isExpectedAndroidSubscription(sub)) {
        if (sub) await sub.unsubscribe().catch(() => false);
        turnOff("此瀏覽器的背景通知尚不支援。");
        return;
      }
      if (!writeReminderConsent(userId, true, usePush ? "push" : "foreground")) {
        if (sub) await sub.unsubscribe().catch(() => false);
        turnOff("無法儲存通知設定，請再試一次。");
        return;
      }
      onEnabledChange(true);
      setStatus({ message: usePush ? "通知已允許。" : "任務到點震動（僅前景）。" });
      refresh();
    }).catch(() => {
      if (currentReminderIntent(epoch)) turnOff("未允許通知，震動提醒未開啟。");
    }).finally(() => {
      authorizationPending.current = false;
      setPending(false);
    });
  }, [loaded, featureEnabled, prepared, userId, refresh, onEnabledChange, turnOff]);

  const onPreferenceChange = useCallback((next: boolean) => {
    if (next) authorize();
    else turnOff();
  }, [authorize, turnOff]);

  const runPreview = useCallback(async () => {
    if (!previewMode || !enabled || !prepared || testInFlight.current) return;
    testInFlight.current = true;
    setTestPending(true);
    const epoch = nextReminderIntent();
    try {
      await startBackgroundPreviewTest(prepared, accessToken, userId);
      if (currentReminderIntent(epoch)) setTestMessage("已接受測試，請立即鎖屏。約 15、30、45 秒各一則測試通知。");
    } catch (error) {
      if (currentReminderIntent(epoch)) setTestMessage(error instanceof Error ? error.message : "測試啟動失敗。");
    } finally {
      testInFlight.current = false;
      setTestPending(false);
    }
  }, [previewMode, enabled, prepared, accessToken, userId]);

  return {
    previewTest: previewMode && allowPreview ? {
      pending: testPending, message: testMessage,
      available: Boolean(enabled && prepared && status?.message.startsWith("測試模式｜已允許通知")),
      start: runPreview,
    } : undefined,
    adminTimelineTestEnabled: adminTestEnabled,
    status,
    authorizationPending: pending || stopping,
    refresh: retry,
    onPreferenceChange,
  };
}
