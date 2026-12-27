"use client";

import { Bell, ChevronRight, ArrowLeft, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { announcementValues, announcementCarouselFrame, taipeiDate, type AnnouncementDraft, type ServiceAnnouncement } from "@/lib/announcements/service-announcements";
import type { AnnouncementBoard } from "./useServiceAnnouncements";
import bannerStyles from "./ServiceAnnouncementBanner.module.css";

const button = "inline-flex min-h-11 items-center justify-center rounded-xl border border-[#785AA5]/25 bg-white px-3 text-sm font-bold text-[#785AA5] disabled:opacity-50";
const input = "mt-1 w-full min-w-0 rounded-xl border border-[#D9DEE7] bg-white px-3 py-2 text-base";
const primary = "min-h-11 rounded-xl bg-[#785AA5] px-4 py-2 text-sm font-black text-white disabled:opacity-50";
const empty = (): AnnouncementDraft => ({ title: "", body: "", important: false, expires_on: "" });

export function ServiceAnnouncementCard({ board }: { board: AnnouncementBoard }) {
  return <button type="button" aria-haspopup="dialog" aria-expanded={board.opened} onClick={board.open}
    className="flex min-h-[100px] min-w-0 flex-col items-start gap-2 rounded-[20px] border border-[#E6EAF0] bg-white p-3 text-left shadow-sm">
    <span className="flex w-full items-center gap-1.5 text-sm font-black"><Bell aria-hidden="true" className="h-5 w-5 shrink-0 text-[#F25D6B]" />服事公告<ChevronRight aria-hidden="true" className="ml-auto h-4 w-4 shrink-0 text-[#785AA5]" /></span>
    <span className="text-xs text-[#64645F]">{board.loading ? "載入中…" : board.error ? "點入重試" : board.active.length + " 則公告"}</span>
    <span className="mt-auto text-xs font-black text-[#785AA5]">{board.important.length ? "有重要公告" : "查看公告"}</span>
  </button>;
}

// Fixed label and actions; only the two title rows move, always upward.
export function ServiceAnnouncementBanner({ board }: { board: AnnouncementBoard }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const count = board.important.length;
  useEffect(() => {
    if (count < 2 || paused || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setIndex(n => n + 1);
    }, 6000);
    return () => window.clearInterval(timer);
  }, [count, paused]);
  const frame = announcementCarouselFrame(count, index);
  if (!frame || board.error) return null;
  const item = board.important[frame.current];
  const previous = frame.previous === null ? null : board.important[frame.previous];
  return <div className="mb-3 flex min-w-0 items-center gap-1 rounded-2xl border-2 border-[#F25D6B] bg-[#B33F50] px-2 text-white shadow-md">
    <button type="button" onClick={board.open} className="flex min-h-[64px] min-w-0 flex-1 items-center gap-2 rounded-xl text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white" aria-label={"重要公告：" + item.title + "，開啟公告"}>
      <span className="flex shrink-0 flex-col items-center justify-center gap-1 border-r border-white/30 pr-2.5 text-xs font-black"><Bell className="h-5 w-5" aria-hidden="true"/>重要公告</span>
      <span className={`min-w-0 flex-1 ${bannerStyles.viewport}`} aria-hidden="true">
        <span key={index} className={`${bannerStyles.track} ${previous ? bannerStyles.slide : ""}`}>
          {previous && <span className={bannerStyles.item}><span className="line-clamp-2 min-w-0 w-full break-words text-base font-black leading-5">{previous.title}</span></span>}
          <span className={bannerStyles.item}><span className="line-clamp-2 min-w-0 w-full break-words text-base font-black leading-5">{item.title}</span></span>
        </span>
      </span>
      <ChevronRight className="h-5 w-5 shrink-0" aria-hidden="true"/>
    </button>
    {count > 1 && <button type="button" onClick={() => setPaused(p => !p)} className="min-h-11 min-w-11 rounded-xl border border-white/40 bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white" aria-label={paused ? "繼續輪播" : "暫停輪播"}>{paused ? <Play className="mx-auto h-4 w-4" aria-hidden="true"/> : <Pause className="mx-auto h-4 w-4" aria-hidden="true"/>}</button>}
  </div>;
}

export function ServiceAnnouncementDialog({ board, isAdmin }: { board: AnnouncementBoard; isAdmin: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const [editing, setEditing] = useState<{ id: string; version: string | null } | null>(null);
  const [draft, setDraft] = useState<AnnouncementDraft>(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [archive, setArchive] = useState(false);
  useEffect(() => {
    if (board.opened && dialog.current && !dialog.current.open) dialog.current.showModal();
    if (!board.opened && dialog.current?.open) dialog.current.close();
  }, [board.opened]);
  const start = (item?: ServiceAnnouncement) => {
    setDraft(item ? { title: item.title, body: item.body, important: item.important, expires_on: item.expires_on ?? "" } : empty());
    setEditing({ id: item?.id ?? crypto.randomUUID(), version: item?.updated_at ?? null });
    setError("");
  };
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!isAdmin || !editing || lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      const values = announcementValues(draft);
      const db = getSupabaseBrowserClient();
      if (editing.version === null) {
        // Stable draft ID makes retry after a lost response safe.
        const { error: insertError } = await db.from("service_announcements").insert({ id: editing.id, ...values });
        if (insertError) {
          const { data } = await db.from("service_announcements").select("title,body,important,expires_on").eq("id", editing.id).maybeSingle();
          if (!data || data.title !== values.title || data.body !== values.body || data.important !== values.important || data.expires_on !== values.expires_on) throw new Error("無法發布公告，請稍後重試。");
        }
      } else {
        const { error: updateError, data } = await db.from("service_announcements").update(values)
          .eq("id", editing.id).eq("updated_at", editing.version).select("id").maybeSingle();
        if (updateError || !data) throw new Error("公告可能已被修改，請重新整理後再編輯。");
      }
      setEditing(null); setDraft(empty()); await board.refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "無法儲存公告。"); }
    finally { lock.current = false; setBusy(false); }
  }
  async function toggleArchive(item: ServiceAnnouncement) {
    if (!isAdmin || lock.current) return;
    if (item.archived && item.expires_on && item.expires_on < taipeiDate()) { start(item); setError("請先調整已到期日期，再重新發布。"); return; }
    if (!window.confirm(item.archived ? "重新發布這則公告？" : "下架這則公告？內容會保留。")) return;
    lock.current = true; setBusy(true); setError("");
    try {
      const { data, error: updateError } = await getSupabaseBrowserClient().from("service_announcements")
        .update({ archived: !item.archived }).eq("id", item.id).eq("updated_at", item.updated_at).select("id").maybeSingle();
      if (updateError || !data) throw new Error("公告可能已被修改，請重新整理後再試。");
      await board.refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "無法更新公告。"); }
    finally { lock.current = false; setBusy(false); }
  }
  const items = isAdmin && archive ? board.rows.filter(row => !board.active.some(active => active.id === row.id)) : board.active;
  return <dialog ref={dialog} aria-labelledby="service-announcements-title" onCancel={event => { event.preventDefault(); if (!busy) board.close(); }}
    className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none overflow-y-auto overscroll-contain border-0 bg-[#FFF9F3] px-4 pb-[max(24px,env(safe-area-inset-bottom))] pt-[max(16px,env(safe-area-inset-top))] text-[#1F2937]">
    {board.opened && <div className="mx-auto max-w-3xl space-y-3">
      <div className="flex items-center gap-3"><button type="button" className={button} disabled={busy} onClick={board.close}><ArrowLeft className="mr-1 h-4 w-4"/>返回</button>
        <h2 id="service-announcements-title" className="min-w-0 flex-1 text-lg font-black">服事公告</h2>
        {isAdmin && !editing && <button type="button" className={primary} onClick={() => start()} disabled={busy}>新增公告</button>}
      </div>
      {error && <p role="alert" className="rounded-xl bg-[#FFF2F4] p-3 text-sm font-bold text-[#B33F50]">{error}</p>}
      {isAdmin && editing && <form className="space-y-3 rounded-2xl border border-[#E6EAF0] bg-white p-4" onSubmit={submit}>
        <label className="block text-sm font-bold">標題<input className={input} required maxLength={80} value={draft.title} onChange={e => setDraft(d => ({ ...d, title: e.target.value }))}/></label>
        <label className="block text-sm font-bold">內容<textarea className={input} rows={5} required maxLength={1500} value={draft.body} onChange={e => setDraft(d => ({ ...d, body: e.target.value }))}/></label>
        <label className="flex min-h-11 items-center gap-2 text-sm font-bold"><input type="checkbox" checked={draft.important} onChange={e => setDraft(d => ({ ...d, important: e.target.checked }))}/>重要公告（頂部提醒）</label>
        <label className="block text-sm font-bold">到期日（選填）<input type="date" className={input} value={draft.expires_on} onChange={e => setDraft(d => ({ ...d, expires_on: e.target.value }))}/></label>
        <p className="text-xs text-[#64645F]">到期日當天仍可查閱；未設定則持續顯示。</p>
        <div className="flex gap-2"><button type="button" className={button} disabled={busy} onClick={() => setEditing(null)}>取消</button><button type="submit" className={primary} disabled={busy}>{busy ? "儲存中…" : editing.version ? "儲存" : "發布公告"}</button></div>
      </form>}
      {isAdmin && <div className="flex gap-2"><button type="button" className={button} aria-pressed={!archive} onClick={() => setArchive(false)}>目前公告</button><button type="button" className={button} aria-pressed={archive} onClick={() => setArchive(true)}>到期／下架</button></div>}
      {board.loading && <p role="status" className="text-sm text-[#64645F]">載入中…</p>}
      {board.error && <button type="button" className={button} onClick={() => void board.refresh()}>無法讀取公告，重新整理</button>}
      {!board.loading && !board.error && !items.length && <p className="rounded-2xl bg-white p-5 text-center text-sm text-[#64645F]">目前沒有公告</p>}
      {items.map(item => <article key={item.id} className="space-y-2 rounded-2xl border border-[#E6EAF0] bg-white p-4">
        <div className="flex flex-wrap items-center gap-2">{item.important && <span className="rounded-full bg-[#FFF2F4] px-2 py-1 text-xs font-black text-[#B33F50]">重要</span>}{item.archived && <span className="text-xs font-bold text-[#64645F]">已下架</span>}{!item.archived && item.expires_on && item.expires_on < taipeiDate() && <span className="text-xs font-bold text-[#64645F]">已到期</span>}</div>
        <h3 className="break-words text-base font-black">{item.title}</h3>
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{item.body}</p>
        <p className="text-xs text-[#64645F]">更新 {new Date(item.updated_at).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", dateStyle: "short", timeStyle: "short" })}{item.expires_on ? " · 到期 " + item.expires_on : ""}</p>
        {isAdmin && <div className="flex gap-2"><button type="button" className={button} disabled={busy} onClick={() => start(item)}>編輯</button><button type="button" className={button} disabled={busy} onClick={() => void toggleArchive(item)}>{item.archived ? "重新發布" : "下架"}</button></div>}
      </article>)}
    </div>}
  </dialog>;
}
