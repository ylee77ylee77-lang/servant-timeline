export type TrainingPreviewResult = "opened" | "fallback" | "cancelled";

// A blank tab is opened synchronously during the user's click, before the
// authenticated file download. Never leave an opener relationship in place.
export function openTrainingPreviewWindow(openWindow: () => Window | null = () => window.open("about:blank", "_blank")): Window | null {
  let popup: Window | null = null;
  try {
    popup = openWindow();
    if (!popup || popup.closed) return null;
    popup.opener = null;
    if (popup.opener !== null) throw new Error("無法隔離新視窗");
    popup.document.title = "正在讀取檔案…";
    if (popup.document.body) popup.document.body.textContent = "正在讀取檔案，請稍候…";
    return popup;
  } catch {
    closeBlankTrainingPreviewWindow(popup);
    return null;
  }
}

// Do not close or overwrite a tab if the user has navigated away themselves.
export function closeBlankTrainingPreviewWindow(popup: Window | null) {
  try {
    if (popup && !popup.closed && popup.location.href === "about:blank") popup.close();
  } catch { /* inaccessible or already closed */ }
}

export function showTrainingPreviewWindow(popup: Window | null, objectUrl: string): TrainingPreviewResult {
  if (!popup) return "fallback";
  try {
    if (popup.closed || popup.location.href !== "about:blank") return "cancelled";
  } catch {
    return "cancelled";
  }
  try {
    popup.location.replace(objectUrl);
    return "opened";
  } catch {
    closeBlankTrainingPreviewWindow(popup);
    return "fallback";
  }
}

// A successful new-window preview owns its blob URL independently of the
// inline preview. Keep it alive while the new window is open, even when the
// user returns to or closes the library. Browser unload releases the URL too.
export function retainTrainingPreviewUrl(popup: Window, objectUrl: string) {
  const timer = window.setInterval(() => {
    try {
      if (!popup.closed) return;
    } catch {
      // Cross-origin window handles may be inaccessible; don't revoke a
      // preview prematurely. The browser releases it when this page unloads.
      return;
    }
    window.clearInterval(timer);
    URL.revokeObjectURL(objectUrl);
  }, 3000);
}
