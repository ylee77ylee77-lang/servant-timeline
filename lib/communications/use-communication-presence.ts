"use client";

import { useEffect, useState } from "react";
import {
  PRESENCE_HEARTBEAT_MS,
  PRESENCE_POLL_MS,
  PRESENCE_REQUEST_TIMEOUT_MS,
  type PeerPresence,
} from "@/lib/communications/presence";

const endpoint = "/api/communications/presence";

// Only send requests while the page is visible and connectivity is available.
// One in-flight request per loop; lifecycle events wake the loop immediately.
function startForegroundLoop(
  token: string,
  method: "GET" | "POST",
  intervalMs: number,
  onResult?: (presence: PeerPresence | null) => void,
) {
  let stopped = false;
  let pageHidden = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | null = null;

  function available() {
    return !stopped && !pageHidden && document.visibilityState === "visible" && navigator.onLine;
  }

  function pause() {
    clearTimeout(timer);
    active?.abort();
    active = null;
    onResult?.(null);
  }

  function schedule() {
    clearTimeout(timer);
    if (available()) timer = setTimeout(() => { void run(); }, intervalMs);
  }

  async function run() {
    if (!available() || active) return;
    const controller = new AbortController();
    active = controller;
    const timeout = setTimeout(() => controller.abort(), PRESENCE_REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(endpoint, {
        method,
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("Presence unavailable");
      if (method === "GET") {
        const body = await response.json() as { presence: PeerPresence };
        if (active === controller && available()) onResult?.(body.presence);
      }
    } catch {
      if (active === controller && available()) onResult?.(null);
    } finally {
      clearTimeout(timeout);
      if (active === controller) {
        active = null;
        schedule();
      }
    }
  }

  function onChange() {
    if (!available()) {
      pause();
      return;
    }
    clearTimeout(timer);
    void run();
  }

  function onPageHide() {
    pageHidden = true;
    pause();
  }

  function onPageShow() {
    pageHidden = false;
    onChange();
  }

  document.addEventListener("visibilitychange", onChange);
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  void run();

  return () => {
    stopped = true;
    clearTimeout(timer);
    active?.abort();
    active = null;
    document.removeEventListener("visibilitychange", onChange);
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
  };
}

export function useCommunicationPresence(token: string | undefined, canUse: boolean, showContacts: boolean) {
  const [result, setResult] = useState<{ token: string; presence: PeerPresence | null } | null>(null);

  useEffect(() => {
    if (!token || !canUse) return;
    return startForegroundLoop(token, "POST", PRESENCE_HEARTBEAT_MS);
  }, [token, canUse]);

  useEffect(() => {
    if (!token || !canUse || !showContacts) return;
    const stop = startForegroundLoop(token, "GET", PRESENCE_POLL_MS, (presence) => {
      setResult({ token, presence });
    });
    return () => {
      stop();
      setResult(null);
    };
  }, [token, canUse, showContacts]);

  return canUse && showContacts && result?.token === token ? result?.presence ?? null : null;
}
