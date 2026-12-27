"use client";

import { Bell, ChevronRight, ArrowLeft } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { announcementValues, announcementCarouselFrame, taipeiDate, type AnnouncementDraft, type ServiceAnnouncement } from "@/lib/announcements/service-announcements";
import type { AnnouncementBoard } from "./useServiceAnnouncements";
import bannerStyles from "./ServiceAnnouncementBanner.module.css";

const button = "inline-flex min-h-11 items-center justify-center rounded-xl border border-[#785AA5]/25 bg-white px-3 text-sm font-bold text-[#785AA5] disabled:opacity-50";
const input = "mt-1 min-h-11 w-full min-w-0 rounded-xl border border-[#D9DEE7] bg-white px-3 py-2 text-base";
const primary = "min-h-11 rounded-xl bg-[#785AA5] px-4 py-2 text-sm font-black text-white disabled:opacity-50";
const empty = (): AnnouncementDraft => ({ title: "", body: "", important: false, expires_on: "" });

export function ServiceAnnouncementCard({ board }: { board: AnnouncementBoard }) {
  return <button type="button" aria-haspopup="dialog" aria-expanded={board.opened} onClick={board.open}
    className="flex min-h-[76px] min-w-0 flex-col items-start justify-center gap-1.5 rounded-[20px] border border-[#E6EAF0] bg-white p-3 text-left shadow-sm">
    <span className="flex w-full items-center gap-1.5 text-sm font-black"><Bell aria-hidden="true" className="h-5 w-5 shrink-0 text-[#F25D6B]" />服事公告<ChevronRight aria-hidden="true" className="ml-auto h-4 w-4 shrink-0 text-[#785AA5]" /></span>
    <span className="text-xs text-[#64645F]">{board.loading ? "載入中…" : board.error ? "點入重試" : board.active.length + " 則公告"}</span>
  </button>;
}

// Only the title moves; the bell and page indicators are stationary.
export function ServiceAnnouncementBanner({ board }: { board: AnnouncementBoard }) {
  const [index, setIndex] = useState(0);
  const [readId, setReadId] = useState<string | null>(null);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const readDialog = useRef<HTMLDialogElement>(null);
  const count = board.important.length;
  const selected = board.important.find(row => row.id === readId);
  const reading = !!selected && !board.error;
  useEffect(() => {
    if (count < 2 || reading || keyboardFocused) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setIndex(n => n + 1);
    }, 6000);
    return () => window.clearInterval(timer);
  }, [count, reading, keyboardFocused]);
  useEffect(() => {
    if (reading && readDialog.current && !readDialog.current.open) readDialog.current.showModal();
    else if (!reading && readDialog.current?.open) readDialog.current.close();
  }, [reading]);
  const frame = announcementCarouselFrame(count, index);
  const item = frame && board.important[frame.current];
  const previous = frame && frame.previous !== null ? board.important[frame.previous] : null;
  return <>
    {frame && item && !board.error && <div className="mb-3 min-w-0 rounded-xl border border-[#F25D6B]/35 bg-[#FFF2F4] text-[#B33F50] shadow-sm">
      <button type="button" onClick={() => setReadId(item.id)}
        onFocus={event => setKeyboardFocused(event.currentTarget.matches(":focus-visible"))} onBlur={() => setKeyboardFocused(false)}
        className="flex min-h-[50px] w-full min-w-0 flex-col justify-center rounded-xl px-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B33F50]" aria-label={"重要公告 " + (frame.current + 1) + "／" + count + "：" + item.title + "，查閱完整公告"}>
        <span className="flex w-full min-w-0 items-center gap-2"><Bell className="h-5 w-5 shrink-0" aria-hidden="true"/>
        <span className={`min-w-0 flex-1 ${bannerStyles.viewport}`} aria-hidden="true">
          <span key={index} className={`${bannerStyles.track} ${previous ? bannerStyles.slide : ""}`}>
            {previous && <span className={bannerStyles.item}><span className="line-clamp-2 min-w-0 w-full break-words text-sm font-black leading-[17px]">{previous.title}</span></span>}
            <span className={bannerStyles.item}><span className="line-clamp-2 min-w-0 w-full break-words text-sm font-black leading-[17px]">{item.title}</span></span>
          </span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true"/></span>
      <span className="flex min-h-2.5 w-full flex-wrap items-center justify-center gap-1.5 pb-0.5" aria-hidden="true">
        {board.important.map((notice, i) => <span key={notice.id} className={"h-1 rounded-full transition-[width,background-color] motion-reduce:transition-none " + (i === frame.current ? "w-3 bg-[#B33F50]" : "w-1 bg-[#B33F50]/65")} />)}
      </span>
      </button>
    </div>}
    <dialog ref={readDialog} aria-label="公告內容" onClose={() => setReadId(null)} onCancel={event => { event.preventDefault(); readDialog.current?.close(); }}
      className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none overflow-y-auto overscroll-contain border-0 bg-[#FFF9F3] px-4 pb-[max(24px,env(safe-area-inset-bottom))] pt-[max(16px,env(safe-area-inset-top))] text-[#1F2937]">
      {selected && <div className="mx-auto max-w-3xl space-y-4"><div className="sticky top-[env(safe-area-inset-top)] z-10 -mx-4 flex min-h-14 items-center gap-2 border-b border-[#E6EAF0] bg-[#FFF9F3] px-4 py-2"><button type="button" className={button} onClick={() => readDialog.current?.close()}><ArrowLeft className="mr-1 h-4 w-4"/>返回</button><h2 className="font-black">公告內容</h2></div>
        <article className="space-y-3 rounded-2xl border border-[#E6EAF0] bg-white p-4"><h3 className="break-words text-xl font-black">{selected.title}</h3><p className="whitespace-pre-wrap break-words text-base leading-relaxed">{selected.body}</p></article>
      </div>}
    </dialog>
  </>;
}

export function ServiceAnnouncementDialog({ board, isAdmin }: { board: AnnouncementBoard; isAdmin: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const [editing, setEditing] = useState<{ id: string; version: string | null } | null>(null);
  const [draft, setDraft] = useState<AnnouncementDraft>(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [archive, setArchive] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => {
    if (isAdmin && board.opened && dialog.current && !dialog.current.open) dialog.current.showModal();
    if ((!isAdmin || !board.opened) && dialog.current?.open) dialog.current.close();
  }, [board.opened, isAdmin]);
  const start = (item?: ServiceAnnouncement) => {
    setDraft(item ? { title: item.title, body: item.body, important: item.important, expires_on: item.expires_on ?? "" } : empty());
    setEditing({ id: item?.id ?? crypto.randomUUID(), version: item?.updated_at ?? null });
    setError("");
    dialog.current?.scrollTo({ top: 0 });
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
      setSelectedId(null); await board.refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "無法更新公告。"); }
    finally { lock.current = false; setBusy(false); }
  }
  const items = archive ? board.rows.filter(row => !board.active.some(active => active.id === row.id)) : board.active;
  const selected = items.find(row => row.id === selectedId);
  function back() {
    if (busy) return;
    setError("");
    if (editing) setEditing(null);
    else if (selectedId) setSelectedId(null);
    else board.close();
    dialog.current?.scrollTo({ top: 0 });
  }
  function selectNotice(id: string) {
    setSelectedId(id);
    setError("");
    dialog.current?.scrollTo({ top: 0 });
  }
  if (!isAdmin) return null;
  return <dialog ref={dialog} aria-labelledby="service-announcements-title" onCancel={event => { event.preventDefault(); back(); }}
    className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none overflow-y-auto overscroll-contain border-0 bg-[#FFF9F3] px-4 pb-[max(24px,env(safe-area-inset-bottom))] pt-[max(16px,env(safe-area-inset-top))] text-[#1F2937]">
    {board.opened && <div className="mx-auto max-w-3xl space-y-3">
      <div className="sticky top-[env(safe-area-inset-top)] z-10 -mx-4 flex min-h-14 items-center gap-2 border-b border-[#E6EAF0] bg-[#FFF9F3] px-4 py-2">
        <button type="button" className={button + " shrink-0"} disabled={busy} onClick={back}><ArrowLeft className="mr-1 h-4 w-4"/>返回</button>
        <h2 id="service-announcements-title" className="min-w-0 flex-1 truncate text-lg font-black">{editing ? (editing.version ? "編輯公告" : "新增公告") : selected ? "公告內容" : "服事公告"}</h2>
        {!editing && !selected && <button type="button" className={primary + " shrink-0"} onClick={() => { setSelectedId(null); start(); }} disabled={busy}>＋ 新增</button>}
      </div>
      {error && <p role="alert" className="rounded-xl bg-[#FFF2F4] p-3 text-sm font-bold text-[#B33F50]">{error}</p>}
      {editing ? <form className="space-y-4 rounded-2xl border border-[#E6EAF0] bg-white p-4" onSubmit={submit}>
        <label className="block text-sm font-bold">標題<input className={input} required maxLength={80} value={draft.title} onChange={e => setDraft(d => ({ ...d, title: e.target.value }))}/></label>
        <label className="block text-sm font-bold">內容<textarea className={input} rows={5} required maxLength={1500} value={draft.body} onChange={e => setDraft(d => ({ ...d, body: e.target.value }))}/></label>
        <label className="flex min-h-11 items-center gap-3 text-sm font-bold"><input className="h-5 w-5 accent-[#785AA5]" type="checkbox" checked={draft.important} onChange={e => setDraft(d => ({ ...d, important: e.target.checked }))}/>重要公告（頂部提醒）</label>
        <label className="block min-w-0 text-sm font-bold">到期日（選填）<input type="date" className={input + " max-w-full"} value={draft.expires_on} onChange={e => setDraft(d => ({ ...d, expires_on: e.target.value }))}/></label>
        <p className="text-xs text-[#64645F]">到期日當天仍可查閱；未設定則持續顯示。</p>
        <div className="grid grid-cols-2 gap-2"><button type="button" className={button} disabled={busy} onClick={() => setEditing(null)}>取消</button><button type="submit" className={primary} disabled={busy}>{busy ? "儲存中…" : editing.version ? "儲存" : "發布公告"}</button></div>
      </form> : selected ? <article className="space-y-4 rounded-2xl border border-[#E6EAF0] bg-white p-4">
        <div className="flex flex-wrap items-center gap-2">{selected.important && <span className="rounded-full bg-[#FFF2F4] px-2 py-1 text-xs font-black text-[#B33F50]">重要</span>}{selected.archived && <span className="text-xs font-bold text-[#64645F]">已下架</span>}{!selected.archived && selected.expires_on && selected.expires_on < taipeiDate() && <span className="text-xs font-bold text-[#64645F]">已到期</span>}</div>
        <h3 className="break-words text-xl font-black">{selected.title}</h3>
        <p className="whitespace-pre-wrap break-words text-base leading-relaxed">{selected.body}</p>
        <p className="text-xs text-[#64645F]">更新 {new Date(selected.updated_at).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", dateStyle: "short", timeStyle: "short" })}{selected.expires_on ? " · 到期 " + selected.expires_on : ""}</p>
        <div className="grid grid-cols-2 gap-2 border-t border-[#E6EAF0] pt-3"><button type="button" className={primary} disabled={busy} onClick={() => start(selected)}>編輯</button><button type="button" className={button} disabled={busy} onClick={() => void toggleArchive(selected)}>{selected.archived ? "重新發布" : "下架"}</button></div>
      </article> : <>
        <div role="group" aria-label="公告狀態" className="grid grid-cols-2 rounded-xl border border-[#E6EAF0] bg-white p-1">
          {([{ archived: false, label: "已發布" }, { archived: true, label: "到期／下架" }] as const).map(({archived, label}) => <button key={label} type="button" aria-pressed={archive === archived} onClick={() => { setArchive(archived); setSelectedId(null); }} className={"min-h-11 rounded-lg text-sm font-bold " + (archive === archived ? "bg-[#F3EEFF] text-[#785AA5]" : "text-[#64645F]")}>{label}</button>)}
        </div>
        {board.loading && <p role="status" className="text-sm text-[#64645F]">載入中…</p>}
        {board.error && <button type="button" className={button} onClick={() => void board.refresh()}>無法讀取公告，重新整理</button>}
        {!board.loading && !board.error && !items.length && <p className="rounded-2xl bg-white p-5 text-center text-sm text-[#64645F]">目前沒有公告</p>}
        {items.length > 0 && <div className="divide-y divide-[#E6EAF0] overflow-hidden rounded-[20px] border border-[#E6EAF0] bg-white">
          {items.map(item => <button key={item.id} type="button" onClick={() => selectNotice(item.id)} className="flex min-h-16 w-full min-w-0 items-center gap-3 p-4 text-left">
            <Bell aria-hidden="true" className={"h-5 w-5 shrink-0 " + (item.important ? "text-[#B33F50]" : "text-[#785AA5]")} />
            <span className="min-w-0 flex-1"><span className="block break-words text-[15px] font-black">{item.title}</span><span className="mt-1 block text-xs text-[#64645F]">{item.important ? "重要 · " : ""}{item.archived ? "已下架 · " : ""}{!item.archived && item.expires_on && item.expires_on < taipeiDate() ? "已到期 · " : ""}{new Date(item.updated_at).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei" })}</span></span>
            <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0 text-[#785AA5]" />
          </button>)}
        </div>}
      </>}
    </div>}
  </dialog>;
}
