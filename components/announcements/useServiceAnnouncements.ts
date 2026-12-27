"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { activeAnnouncements, ANNOUNCEMENT_REFRESH_MS, ANNOUNCEMENT_SELECT, type ServiceAnnouncement } from "@/lib/announcements/service-announcements";

type Feed = { account: string; rows: ServiceAnnouncement[]; error: boolean; loading: boolean };

export function useServiceAnnouncements(enabled: boolean, account: string) {
  const [feed, setFeed] = useState<Feed>({ account, rows: [], error: false, loading: true });
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const request = useRef(0);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!enabled) return;
    const id = ++request.current;
    try {
      let query = getSupabaseBrowserClient().from("service_announcements").select(ANNOUNCEMENT_SELECT)
        .order("important", { ascending: false }).order("updated_at", { ascending: false });
      if (signal) query = query.abortSignal(signal);
      const { data, error } = await query;
      if (error) throw error;
      if (!signal?.aborted && request.current === id) setFeed({ account, rows: (data ?? []) as ServiceAnnouncement[], loading: false, error: false });
    } catch {
      if (!signal?.aborted && request.current === id) setFeed({ account, rows: [], loading: false, error: true });
    }
  }, [enabled, account]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer: number | undefined, running = false;
    const tick = async () => {
      if (controller.signal.aborted || running) return;
      window.clearTimeout(timer);
      running = true;
      try { if (document.visibilityState === "visible") await refresh(controller.signal); }
      finally {
        running = false;
        if (!controller.signal.aborted) timer = window.setTimeout(() => void tick(), ANNOUNCEMENT_REFRESH_MS);
      }
    };
    const resume = () => { if (document.visibilityState === "visible") void tick(); };
    void tick();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    return () => {
      controller.abort();
      ++request.current;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [enabled, refresh]);
  const current = enabled && feed.account === account ? feed : { account, rows: [], error: false, loading: true };
  const active = activeAnnouncements(current.rows);
  return { ...current, active, important: active.filter(row => row.important), opened: enabled && openedFor === account,
    open: () => { if (enabled) { setOpenedFor(account); void refresh(); } },
    close: () => setOpenedFor(null), refresh };
}
export type AnnouncementBoard = ReturnType<typeof useServiceAnnouncements>;
