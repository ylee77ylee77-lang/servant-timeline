"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  isAppleMobile, isAndroidChrome, isStandaloneReminderApp, canUseBackgroundPush,
  getBackgroundDeviceConfig, getBackgroundPreviewConfig, startBackgroundPreviewTest,
  prepareBackgroundDevice, subscribeFromGesture,
  readReminderConsent, writeReminderConsent, nextReminderIntent, currentReminderIntent,
  hasGrantedReminderConsent, hasPushReminderConsent, notificationPermission, requestForegroundReminderPermission, isExpectedAndroidSubscription,
  revokeBackgroundDevice, syncBackgroundDevice,
  createReminderBindingIntent, isCurrentReminderBindingIntent,
  isReminderIntentStorageEvent, invalidateLocalReminderIntent,
  type PreparedReminder, type DeviceSyncStatus,
} from "@/lib/notifications/background-device-client";
import { resolveReminderTarget, reminderTargetKey, bindingMatchesTarget } from "@/lib/notifications/reminder-binding";
import { runReminderSyncCycle } from "@/lib/notifications/reminder-sync-cycle";

type Input = {
  accessToken: string; userId: string; loaded: boolean; enabled: boolean;
  now: number;
  onEnabledChange: (enabled: boolean) => void;
  serviceType: string; checkInId: string; allowPreview?: boolean; adminTestService?: string;
  allowRehearsal?: boolean; rehearsalMode?: boolean; rehearsalId?: string;
};

export function useBackgroundReminders({ accessToken, userId, loaded, enabled, now, onEnabledChange, serviceType, checkInId, allowPreview = false, adminTestService = "", allowRehearsal = false, rehearsalMode = false, rehearsalId = "" }: Input) {
  const target = useMemo(() => resolveReminderTarget({ serviceType, checkInId, adminTestService, rehearsalMode, rehearsalId }),
    [serviceType, checkInId, adminTestService, rehearsalMode, rehearsalId]);
  const targetKey = reminderTargetKey(target);
  const [featureEnabled, setFeatureEnabled] = useState(false);
  const [formalEnabled, setFormalEnabled] = useState(false);
  const [adminTestEnabled, setAdminTestEnabled] = useState(false);
  const [rehearsalEnabled, setRehearsalEnabled] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const [testPending, setTestPending] = useState(false);
  const [testMessage, setTestMessage] = useState("");
  const testInFlight = useRef(false);
  const [prepared, setPrepared] = useState<PreparedReminder | null>(null);
  const [preparedOwner, setPreparedOwner] = useState("");
  const preparedCache = useRef<{ userId: string; key: string; device: PreparedReminder } | null>(null);
  const [configurationOwner, setConfigurationOwner] = useState("");
  const [configurationReady, setConfigurationReady] = useState(false);
  const [status, setStatus] = useState<DeviceSyncStatus | null>(null);
  const [bindingOwner, setBindingOwner] = useState("");
  const previousUser = useRef(userId);
  const [revision, setRevision] = useState(0);
  const authorizationPending = useRef(false);
  const preparationInFlight = useRef(false);
  const androidConfigKnown = useRef(false);
  const stopInFlight = useRef(false);
  const stopFailed = useRef(false);
  const cancelPreparation = useRef<(() => void) | null>(null);
  const cancelSync = useRef<(() => void) | null>(null);
  const manualOff = useRef(false);
  const [externalPause, setExternalPause] = useState(false);
  const [pending, setPending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const refresh = useCallback(() => {
    manualOff.current = false;
    setExternalPause(false);
    setRevision(value => value + 1);
  }, []);

  const turnOff = useCallback((message = "震動提醒已關閉。") => {
    if (stopInFlight.current) return;
    const epoch = nextReminderIntent();
    manualOff.current = true;
    cancelPreparation.current?.();
    cancelSync.current?.();
    const hadConsent = readReminderConsent()?.userId === userId;
    writeReminderConsent(userId, false);
    onEnabledChange(false);
    setTestMessage("");
    setStatus({ message, state: "disabled" });
    if (!isAppleMobile() && !isAndroidChrome() && !hadConsent && !stopFailed.current) return;
    stopInFlight.current = true;
    const retrying = stopFailed.current;
    stopFailed.current = false;
    setStopping(true);
    void revokeBackgroundDevice(accessToken, () => currentReminderIntent(epoch)).catch(() => false).then(stopped => {
      if (!currentReminderIntent(epoch)) return;
      stopFailed.current = !stopped;
      if (!stopped) setStatus({
        message: "尚未確認停止通知，請重新檢查。", action: "retry", state: "error",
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

  useEffect(() => {
    if (previousUser.current === userId) return;
    previousUser.current = userId;
    invalidateLocalReminderIntent();
    cancelPreparation.current?.();
    cancelSync.current?.();
    manualOff.current = false;
    let disposed = false;
    void Promise.resolve().then(() => {
      if (disposed) return;
      setExternalPause(false);
      setBindingOwner("");
      if (!hasGrantedReminderConsent(userId)) onEnabledChange(false);
      setStatus({ state: "waiting", message: "尚未確認此帳號的通知堂次。" });
    });
    return () => { disposed = true; };
  }, [userId, onEnabledChange]);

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

  // Another tab's OFF, sign-out, or new target wins. Do not immediately write
  // an opposing intent; the user may explicitly retry or return to this tab.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (!isReminderIntentStorageEvent(event.key)) return;
      invalidateLocalReminderIntent();
      cancelPreparation.current?.();
      cancelSync.current?.();
      preparationInFlight.current = false;
      setExternalPause(true);
      if (!hasGrantedReminderConsent(userId)) {
        onEnabledChange(false);
        setStatus({ state: "disabled", message: "此帳號的震動提醒已在其他頁面關閉。" });
      } else {
        setStatus({ state: "waiting", message: "通知設定已在其他頁面變更，請重新檢查。", action: "retry" });
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [userId, onEnabledChange]);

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
    const currentPreparation = () => !disposed && !manualOff.current && !externalPause
      && !authorizationPending.current && !stopInFlight.current;
    async function prepare() {
      preparationInFlight.current = true;
      try {
        // A failed request is unknown, not a disabled feature, on iPhone too.
        // Publish configuration only after every applicable request succeeds.
        const [formalKey, adminTestKey, rehearsalKey] = await Promise.all([
          getBackgroundDeviceConfig(accessToken),
          allowPreview ? getBackgroundDeviceConfig(accessToken, true) : null,
          allowRehearsal ? getBackgroundDeviceConfig(accessToken, false, true) : null,
        ]);
        const previewKey = !formalKey && allowPreview && apple && !adminTestKey && !rehearsalKey ? await getBackgroundPreviewConfig(accessToken) : null;
        const key = formalKey ?? adminTestKey ?? rehearsalKey ?? previewKey;
        if (disposed) return;
        setPreviewMode(Boolean(previewKey));
        setFormalEnabled(Boolean(formalKey));
        setAdminTestEnabled(Boolean(adminTestKey));
        setRehearsalEnabled(Boolean(rehearsalKey));
        setFeatureEnabled(Boolean(key));
        setConfigurationOwner(userId);
        setConfigurationReady(true);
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
            const stopped = await revokeBackgroundDevice(accessToken, currentPreparation);
            if (disposed || authorizationPending.current || stopInFlight.current) return;
            if (!stopped) {
              stopFailed.current = true;
              setStatus({ message: "尚未確認停止通知，請重新檢查。", action: "retry" });
              return;
            }
            androidConfigKnown.current = true;
            setStatus({ message: "任務到點震動（僅前景）。" });
          } else if (!stopFailed.current && !stopInFlight.current) {
            // Authoritatively disabled features must not leave an older hall
            // active. A transport/configuration error never enters this path.
            const stopped = await revokeBackgroundDevice(accessToken, currentPreparation);
            if (disposed || authorizationPending.current || stopInFlight.current) return;
            if (!stopped) {
              stopFailed.current = true;
              setStatus({ state: "error", message: "尚未確認停止通知，請重新檢查。", action: "retry" });
            } else setStatus({ state: "disabled", message: "此環境尚未開放任務通知。" });
          }
          return;
        }
        if ((apple && !isStandaloneReminderApp()) || !canUseBackgroundPush()) {
          setPrepared(null);
          setStatus({ message: "請加入 iPhone 主畫面，從圖示開啟系統後允許通知。" });
          return;
        }
        if (authorizationPending.current || stopInFlight.current) return;
        const cached = preparedCache.current;
        const device = cached?.userId === userId && cached.key === key
          ? cached.device : await prepareBackgroundDevice(key, userId, currentPreparation);
        if (disposed || authorizationPending.current || stopInFlight.current) return;
        // Clear stale subscriptions before exposing the switch's prepared device.
        const granted = hasGrantedReminderConsent(userId);
        if (!granted || (android && !hasPushReminderConsent(userId))) {
          if (!granted && readReminderConsent()?.userId === userId) writeReminderConsent(userId, false);
          const stopped = await revokeBackgroundDevice(accessToken, currentPreparation);
          if (disposed || authorizationPending.current || stopInFlight.current) return;
          if (!stopped) {
            setPrepared(null);
            stopFailed.current = true;
            setStatus({ message: "尚未確認停止通知，請重新檢查。", action: "retry" });
            return;
          }
        }
        preparedCache.current = { userId, key, device };
        setPreparedOwner(userId);
        setPrepared(device);
        if (android) {
          androidConfigKnown.current = true;
          if (granted && !hasPushReminderConsent(userId)) {
            setStatus({ message: "目前僅前景震動；重新開啟可啟用背景通知。" });
          } else if (!granted) {
            setStatus({ message: "允許通知後，鎖屏也能收到提醒。" });
          }
        }
      } catch (error) {
        if (!disposed) {
          // Preserve the prepared worker and subscription through network
          // failures. No feature flag or consent changes on a failed fetch.
          setConfigurationReady(false);
          setStatus({ state: "error", message: "通知設定讀取失敗，尚未確認提醒堂次，請重新檢查。", action: "retry" });
        }
        throw error;
      } finally {
        if (!disposed) preparationInFlight.current = false;
      }
    }
    const cancel = runReminderSyncCycle({
      run: prepare,
      isCurrent: () => !disposed && !manualOff.current && !externalPause,
      onResult: () => {}, onError: () => {}, shouldRetry: () => false,
    });
    const stopPreparation = () => {
      disposed = true;
      cancel();
      preparationInFlight.current = false;
    };
    cancelPreparation.current = stopPreparation;
    return stopPreparation;
  }, [accessToken, userId, revision, refresh, allowPreview, allowRehearsal, turnOff, targetKey, externalPause]);

  useEffect(() => {
    if (!featureEnabled || !prepared || preparedOwner !== userId || !loaded || !enabled || !configurationReady || configurationOwner !== userId || externalPause) return;
    if (isAndroidChrome() && !hasPushReminderConsent(userId)) return;
    let disposed = false;
    let intentId: string;
    try { intentId = createReminderBindingIntent(userId); }
    catch {
      void Promise.resolve().then(() => {
        if (!disposed) setStatus({ state: "error", message: "無法儲存通知堂次，請重新檢查。", action: "retry" });
      });
      return () => { disposed = true; };
    }
    const current = () => !disposed && !manualOff.current && !stopInFlight.current
      && hasGrantedReminderConsent(userId) && isCurrentReminderBindingIntent(userId, intentId);
    const cancel = runReminderSyncCycle({
      run: async () => {
        if (current()) setStatus({ state: "syncing", message: "正在確認通知堂次，尚未完成同步…" });
        return syncBackgroundDevice({ prepared, accessToken, userId, enabled, target, intentId,
          previewMode, formalEnabled, adminTestEnabled, rehearsalEnabled, isCurrent: current });
      },
      isCurrent: current,
      onResult: result => {
        if (disposed || authorizationPending.current) return;
        if (!hasGrantedReminderConsent(userId) || result.action === "authorize") {
          turnOff("通知未啟用，請重新開啟震動提醒。");
        } else {
          if (result.state === "bound") setBindingOwner(userId);
          setStatus(result);
        }
      },
      onError: () => setStatus({ state: "error", message: "尚未確認通知堂次，請重新檢查。", action: "retry" }),
      shouldRetry: result => result.retryable === true,
    });
    cancelSync.current = cancel;
    return () => { disposed = true; cancel(); };
  }, [featureEnabled, prepared, preparedOwner, accessToken, userId, loaded, enabled, target, previewMode, formalEnabled, adminTestEnabled, rehearsalEnabled, turnOff, configurationReady, configurationOwner, externalPause, revision]);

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
        || (usePush && (preparationInFlight.current || !featureEnabled || !prepared || preparedOwner !== userId || !configurationReady || configurationOwner !== userId || !canUseBackgroundPush()))) {
      setStatus({ message: "通知尚未就緒，請重新檢查。", action: "retry" });
      return;
    }
    if (!usePush && (typeof navigator.vibrate !== "function" || notificationPermission() === undefined)) {
      setStatus({ message: "此裝置不支援震動提醒。" });
      return;
    }
    const epoch = nextReminderIntent();
    manualOff.current = false;
    setExternalPause(false);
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
      // ON records consent. Only a server acknowledgement may say bound.
      setStatus({ state: usePush ? "syncing" : "waiting", message: usePush ? "通知已允許，正在確認提醒堂次…" : "任務到點震動（僅前景）。" });
      refresh();
    }).catch(() => {
      if (currentReminderIntent(epoch)) turnOff("未允許通知，震動提醒未開啟。");
    }).finally(() => {
      authorizationPending.current = false;
      setPending(false);
    });
  }, [loaded, featureEnabled, prepared, preparedOwner, userId, refresh, onEnabledChange, turnOff, configurationReady, configurationOwner]);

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

  // Render-time comparison prevents even one frame displaying the previous
  // hall as confirmed after the user selects a new target.
  const bindingExpired = status?.binding?.expiresAt && Date.parse(status.binding.expiresAt) <= now;
  const visibleStatus: DeviceSyncStatus | null = enabled && status?.state === "bound"
    && (bindingOwner !== userId || !bindingMatchesTarget(target, status.binding ?? null, now))
    ? bindingOwner === userId && bindingExpired && bindingMatchesTarget(target, status.binding ?? null, Number.NEGATIVE_INFINITY)
      ? { state: "waiting", message: "本堂背景提醒已結束，請重新檢查。", action: "retry" }
      : { state: "syncing", message: "正在確認通知堂次，尚未完成同步…" }
    : status;

  return {
    previewTest: previewMode && allowPreview ? {
      pending: testPending, message: testMessage,
      available: Boolean(enabled && prepared && status?.message.startsWith("測試模式｜已允許通知")),
      start: runPreview,
    } : undefined,
    adminTimelineTestEnabled: adminTestEnabled,
    status: visibleStatus,
    authorizationPending: pending || stopping,
    refresh: retry,
    onPreferenceChange,
  };
}
