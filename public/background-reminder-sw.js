/* The formal worker only handles visible task alerts. No request caching. */
self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("activate", event => { event.waitUntil(self.clients.claim()); });

self.addEventListener("push", event => {
  event.waitUntil((async () => {
    let payload;
    try { payload = event.data?.json(); } catch { payload = null; }
    // Web Push on iOS requires a visible notification. A malformed or stale
    // payload can still show a generic alert, never untrusted arbitrary text.
    const preview = payload?.kind === "service-task-reminder-preview";
    const adminTest = payload?.kind === "service-task-reminder-admin-test";
    const rehearsal = payload?.kind === "service-task-reminder-rehearsal";
    const valid = payload && (payload.kind === "service-task-reminder" || preview || adminTest || rehearsal)
      && /^[0-9a-f-]{36}$/i.test(payload.id)
      && ["六晚崇", "主一堂", "主二堂"].includes(payload.service)
      && /^\d{4}-\d{2}-\d{2}$/.test(payload.date)
      && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(payload.time);
    // The date remains validated in the payload; only the display is concise.
    // Distinct titles prevent rehearsal, preview and admin tests being confused with live service.
    await self.registration.showNotification(rehearsal ? "夏凱納招待｜演練提醒" : preview ? "夏凱納招待｜模擬任務" : adminTest ? "夏凱納招待｜測試任務" : "夏凱納招待｜任務提醒", {
      body: valid ? payload.service + "｜" + payload.time + " 任務到點" : "請回到招待服事系統確認目前任務。",
      icon: "/logo.png",
      tag: valid ? "shekinah-task-" + payload.id : "shekinah-task-reminder",
      // Preserve Apple's existing options. On Android request a single
      // short task vibration; actual behavior depends on OS/channel settings.
      ...(/Android/i.test(self.navigator?.userAgent ?? "") ? { vibrate: [200] } : {}),
    });
  })());
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = new URL("/", self.location.origin);
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find(client => {
      try { return new URL(client.url).origin === url.origin && new URL(client.url).pathname === "/"; }
      catch { return false; }
    });
    if (existing) return existing.focus();
    return self.clients.openWindow(url.href);
  })());
});
