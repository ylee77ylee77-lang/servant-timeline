"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { MessageSquare, ChevronRight, X, ArrowLeft, Heart } from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import { SystemAvatar } from "@/components/profile/SystemAvatar";
import { normalizeAvatarConfig } from "@/lib/profile/avatar";
import { BOARD_PAGE_SIZE, BOARD_REFRESH_MS, BOARD_SUMMARY_REFRESH_MS, mergeBoardItems, refreshBoardPages, type BoardPage } from "@/lib/message-board/feed-refresh";

type Post = {
  id: string; parentId: string | null; author: string; avatarConfig: unknown;
  body: string; own: boolean; visibility: "visible" | "masked" | "hidden";
  createdAt: string; updatedAt: string; likes: number; liked: boolean; replies: number;
};
type Review = { id: string; author: string; body: string; publicBody: string; visibility: string; reasons: string[]; updatedAt: string; reports: number };
type Result<T> = BoardPage<T> & { threadHeader?: { body: string; visibility: Post["visibility"] } };
const date = (value: string) => new Date(value).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const actionClass = "min-h-11 rounded-xl px-3 text-sm font-bold text-[#785AA5] disabled:opacity-50";
const inputClass = "w-full rounded-2xl border border-[#E6EAF0] bg-white p-3 text-base text-[#1F2937] focus:border-[#785AA5] focus:outline-none";

export function MessageBoard() {
  const { session, isAdmin } = useAuth();
  const dialog = useRef<HTMLDialogElement>(null);
  const requestNumber = useRef(0);
  const summaryRequestNumber = useRef(0);
  const [opened, setOpened] = useState(false);
  const [summary, setSummary] = useState<Post | null>(null);
  const [summaryError, setSummaryError] = useState(false);
  const [posts, setPosts] = useState<Post[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [thread, setThread] = useState<Post | null>(null);
  const [reviewMode, setReviewMode] = useState(false);
  const [body, setBody] = useState("");
  const [editing, setEditing] = useState<Post | null>(null);
  const [reporting, setReporting] = useState<Post | null>(null);
  const [reason, setReason] = useState("inappropriate");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const api = useCallback(async <T,>(query = "", payload?: Record<string, unknown>, signal?: AbortSignal): Promise<T> => {
    const res = await fetch("/api/message-board" + query, {
      method: payload ? "POST" : "GET",
      headers: { Authorization: "Bearer " + session.access_token, ...(payload ? { "Content-Type": "application/json" } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
      cache: "no-store", signal,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "暫時無法讀取留言板。");
    return data as T;
  }, [session.access_token]);

  const refreshSummary = useCallback(async (signal?: AbortSignal) => {
    const current = ++summaryRequestNumber.current;
    try {
      const data = await api<Result<Post>>("?summary=1", undefined, signal);
      if (!signal?.aborted && current === summaryRequestNumber.current) { setSummary(data.items[0] ?? null); setSummaryError(false); }
    } catch { if (!signal?.aborted && current === summaryRequestNumber.current) { setSummary(null); setSummaryError(true); } }
  }, [api]);
  // Keep the compact check-in preview current without polling in the background.
  useEffect(() => {
    if (opened) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let running = false;
    const tick = async () => {
      if (controller.signal.aborted || running) return;
      window.clearTimeout(timer);
      running = true;
      try {
        if (document.visibilityState === "visible") await refreshSummary(controller.signal);
      } finally {
        running = false;
        if (!controller.signal.aborted) timer = window.setTimeout(() => { void tick(); }, BOARD_SUMMARY_REFRESH_MS);
      }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void tick(); };
    timer = window.setTimeout(() => { void tick(); }, 0);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort(); window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [opened, refreshSummary]);

  const load = useCallback(async (nextThread: Post | null, nextReview: boolean, offset = 0, refreshCount = 0, signal?: AbortSignal) => {
    const current = ++requestNumber.current;
    const silent = refreshCount > 0;
    if (!silent) { setLoading(true); setError(""); }
    const isCurrent = () => current === requestNumber.current && !signal?.aborted;
    const query = nextReview ? "?mode=review" : nextThread ? "?thread=" + nextThread.id : "?";
    const suffix = query.endsWith("?") ? "" : "&";
    const readPage = <T,>(cursor: number, limit: number) => api<Result<T>>(query + suffix + "offset=" + cursor + "&limit=" + limit, undefined, signal);
    try {
      if (nextReview) {
        const read = (cursor: number, limit: number) => readPage<Review>(cursor, limit);
        const data = silent ? await refreshBoardPages(refreshCount, read) : await read(offset, BOARD_PAGE_SIZE);
        if (!isCurrent()) return;
        setError("");
        setReviews(previous => offset ? mergeBoardItems(previous, data.items) : data.items);
        setMore(data.more);
      } else {
        let threadHeader: Result<Post>["threadHeader"];
        const read = async (cursor: number, limit: number) => {
          const data = await readPage<Post>(cursor, limit);
          threadHeader = data.threadHeader;
          return data;
        };
        const data = silent ? await refreshBoardPages(refreshCount, read) : await read(offset, BOARD_PAGE_SIZE);
        if (!isCurrent()) return;
        if (nextThread && threadHeader) {
          const next = threadHeader;
          setThread(previous => previous?.id === nextThread.id && (previous.body !== next.body || previous.visibility !== next.visibility)
            ? { ...previous, ...next } : previous);
        }
        setError("");
        setPosts(previous => offset ? mergeBoardItems(previous, data.items) : data.items);
        setMore(data.more);
      }
    } catch (e) {
      if (isCurrent()) {
        setError(e instanceof Error ? e.message : "讀取失敗，請重試。");
        if (!offset) { setPosts([]); setReviews([]); setMore(false); }
      }
    } finally {
      // A background refresh never owns the foreground loading state.
      if (!silent && isCurrent()) setLoading(false);
    }
  }, [api]);

  // Only an open, visible board polls. Refresh existing rows by id and keep the
  // composer, edit draft, and selected thread intact. Navigation/writes win races.
  useEffect(() => {
    if (!opened || busy || loading) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let running = false;
    const tick = async () => {
      if (controller.signal.aborted || running || !dialog.current?.open) return;
      window.clearTimeout(timer);
      running = true;
      try {
        if (document.visibilityState === "visible") {
          await load(thread, reviewMode, 0, Math.max(BOARD_PAGE_SIZE, reviewMode ? reviews.length : posts.length), controller.signal);
        }
      } finally {
        running = false;
        if (!controller.signal.aborted) timer = window.setTimeout(() => { void tick(); }, BOARD_REFRESH_MS);
      }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void tick(); };
    timer = window.setTimeout(() => { void tick(); }, BOARD_REFRESH_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort(); window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [opened, busy, loading, thread, reviewMode, posts.length, reviews.length, load]);

  function navigate(nextThread: Post | null, nextReview = false) {
    setThread(nextThread); setReviewMode(nextReview); setPosts([]); setReviews([]); setMore(false);
    setBody(""); setEditing(null); setReporting(null); setNotice("");
    void load(nextThread, nextReview);
  }
  function open() {
    dialog.current?.showModal();
    setOpened(true);
    navigate(null);
    void refreshSummary();
  }
  function close() {
    requestNumber.current++;
    setOpened(false); setLoading(false);
    dialog.current?.close();
    setPosts([]); setReviews([]); setBody(""); setThread(null); setEditing(null); setReporting(null);
  }
  async function mutate(payload: Record<string, unknown>, success = "") {
    if (busy) return false;
    requestNumber.current++; setLoading(false);
    setBusy(true); setError(""); setNotice("");
    try {
      await api("", payload);
      if (dialog.current?.open) {
        if (payload.action === "delete" && payload.id === thread?.id) navigate(null);
        else await load(thread, reviewMode);
        setNotice(success);
      }
      void refreshSummary();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作未完成，請重試。");
      return false;
    } finally { setBusy(false); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!body.trim() || Array.from(body).length > 500) return;
    const ok = await mutate(editing
      ? { action: "edit", id: editing.id, body, expected: editing.updatedAt }
      : { action: "create", parentId: thread?.id ?? null, body }, editing ? "已更新留言。" : "已送出留言。");
    if (ok) { setBody(""); setEditing(null); }
  }

  return <>
    <button type="button" onClick={open} className="mb-5 flex min-h-24 w-full items-center gap-3 rounded-[24px] border border-[#E6EAF0] bg-white p-4 text-left shadow-sm">
      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#F3EEFF] text-[#785AA5]"><MessageSquare size={23} /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-base font-black text-[#1F2937]">留言板</span>
        <span className="mt-1 block truncate text-sm text-[#7A7A73]">{summary ? summary.body : summaryError ? "點此重新載入" : "分享、交流與彼此鼓勵"}</span>
      </span>
      <ChevronRight className="shrink-0 text-[#785AA5]" size={20} />
    </button>
    <dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!busy) close(); }} className="fixed inset-0 m-auto h-[100dvh] max-h-[100dvh] w-full max-w-xl overflow-hidden border-0 bg-[#FFF9F3] p-0 text-[#1F2937] backdrop:bg-black/40 sm:h-[90dvh] sm:rounded-[24px]">
      <div className="flex h-full flex-col">
        <header className="flex shrink-0 items-center gap-2 border-b border-[#E6EAF0] bg-white px-4 pb-3 pt-[max(12px,env(safe-area-inset-top))]">
          {(thread || reviewMode) && <button type="button" disabled={busy} onClick={() => navigate(null)} className={actionClass} aria-label="返回留言板"><ArrowLeft size={22}/></button>}
          <h2 className="min-w-0 flex-1 text-lg font-black">{reviewMode ? "留言審核" : thread ? "留言與回覆" : "留言板"}</h2>
          {isAdmin && !reviewMode && !thread && <button type="button" disabled={busy} onClick={() => navigate(null, true)} className={actionClass}>審核</button>}
          <button type="button" onClick={() => load(thread, reviewMode)} disabled={busy || loading} className={actionClass}>更新</button>
          <button type="button" disabled={busy} onClick={close} className={actionClass} aria-label="關閉留言板"><X size={22}/></button>
        </header>
        <main className="flex-1 overflow-y-auto overscroll-contain px-4 py-4">
          {error && <p role="alert" className="mb-3 rounded-xl bg-[#FFF2F4] p-3 text-sm font-bold text-[#B33E4B]">{error}</p>}
          {notice && <p role="status" className="mb-3 text-sm text-[#785AA5]">{notice}</p>}
          {thread && !reviewMode && !error && <article className="mb-3 rounded-2xl border border-[#E6EAF0] bg-white p-4">
            <p className="font-bold">{thread.author}</p>
            <p className="mt-2 whitespace-pre-wrap break-words text-sm">{thread.body}</p>
          </article>}
          {reviewMode ? <>
            <p className="mb-3 text-sm text-[#7A7A73]">以下原文僅供管理員審核，請勿轉發。</p>
            {reviews.map(item => <article key={item.id} className="mb-3 rounded-2xl border border-[#E6EAF0] bg-white p-4">
              <p className="font-bold">{item.author || "同工"} <span className="text-xs font-normal text-[#7A7A73]">｜檢舉 {item.reports}</span></p>
              <p className="mt-2 text-xs font-bold text-[#785AA5]">{item.reasons.join("、") || "同工檢舉"}</p>
              <p className="mt-2 whitespace-pre-wrap break-words">{item.body}</p>
              {item.visibility !== "visible" && <p className="mt-2 text-xs text-[#7A7A73]">目前公開：{item.publicBody || "不公開"}</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                <button disabled={busy} type="button" className={actionClass} onClick={() => {
                  if (window.confirm("確認公開原文？請先確認未含不當內容及個人資訊。")) void mutate({ action: "approve", id: item.id, expected: item.updatedAt }, "已完成審核。");
                }}>核准公開</button>
                <button disabled={busy} type="button" className={actionClass + " !text-[#B33E4B]"} onClick={() => {
                  if (window.confirm("確認隱藏此留言？作者仍可看到原文。")) void mutate({ action: "hide", id: item.id, expected: item.updatedAt }, "已隱藏留言。");
                }}>隱藏留言</button>
              </div>
            </article>)}
          </> : posts.map(item => <article key={item.id} className="mb-3 rounded-2xl border border-[#E6EAF0] bg-white p-4">
            <div className="flex min-w-0 items-center gap-3">
              <SystemAvatar config={normalizeAvatarConfig(item.avatarConfig)} displayName={item.author} size={36}/>
              <div className="min-w-0 flex-1"><p className="break-words font-bold">{item.author}{item.own ? "（我）" : ""}</p><p className="text-xs text-[#7A7A73]">{date(item.createdAt)}</p></div>
            </div>
            {item.own && item.visibility !== "visible" && <p className="mt-3 rounded-xl bg-[#FFF2F4] px-3 py-2 text-xs font-bold text-[#B33E4B]">{item.visibility === "hidden" ? "僅自己與審核管理員可見" : "部分內容僅自己與審核管理員可見"}</p>}
            <p className="mt-3 whitespace-pre-wrap break-words text-[15px] leading-relaxed">{item.body}</p>
            <div className="mt-2 flex flex-wrap items-center gap-1">
              {!(item.own && item.visibility === "hidden") && <>
                <button type="button" disabled={busy} aria-pressed={item.liked} className={actionClass + " inline-flex items-center gap-1"} onClick={() => mutate({ action: "like", id: item.id, liked: !item.liked })}><Heart size={17} fill={item.liked ? "#F25D6B" : "none"} color={item.liked ? "#F25D6B" : "currentColor"}/>{item.likes}</button>
                {!thread && !item.parentId && <button type="button" className={actionClass} disabled={busy} onClick={() => navigate(item)}>回覆 {item.replies}</button>}
              </>}
              {item.own ? <>
                <button type="button" className={actionClass} disabled={busy} onClick={() => { setEditing(item); setBody(item.body); setReporting(null); }}>編輯</button>
                <button type="button" className={actionClass} disabled={busy} onClick={() => { if (window.confirm("確定刪除這則留言？")) void mutate({ action: "delete", id: item.id }, "已刪除留言。"); }}>刪除</button>
              </> : <button type="button" disabled={busy} className={actionClass} onClick={() => { setReporting(item); setReason("inappropriate"); }}>檢舉</button>}
            </div>
          </article>)}
          {loading && <p role="status" className="py-6 text-center text-sm text-[#7A7A73]">載入中…</p>}
          {!loading && !error && (reviewMode ? reviews.length === 0 : posts.length === 0) && <p className="py-8 text-center text-sm text-[#7A7A73]">{reviewMode ? "目前沒有待審核留言" : thread ? "還沒有回覆" : "還沒有留言，歡迎分享。"}</p>}
          {more && <button type="button" disabled={loading || busy} onClick={() => load(thread, reviewMode, reviewMode ? reviews.length : posts.length)} className={actionClass + " w-full"}>載入更多</button>}
        </main>
        {reporting && <form className="shrink-0 space-y-2 border-t border-[#E6EAF0] bg-white p-4" onSubmit={async e => { e.preventDefault(); if (await mutate({ action: "report", id: reporting.id, reason }, "已送出檢舉。")) setReporting(null); }}>
          <label className="block text-sm font-bold" htmlFor="board-report">檢舉原因</label>
          <select id="board-report" value={reason} onChange={e => setReason(e.target.value)} className={inputClass}>
            <option value="inappropriate">不當內容</option><option value="privacy">個人資訊</option><option value="harassment">騷擾或攻擊</option><option value="other">其他</option>
          </select>
          <div className="flex justify-end gap-2"><button type="button" className={actionClass} onClick={() => setReporting(null)}>取消</button><button disabled={busy} className={actionClass}>送出檢舉</button></div>
        </form>}
        {!reviewMode && !reporting && (!thread || (!error && thread.visibility !== "hidden") || editing) && <form onSubmit={submit} className="shrink-0 border-t border-[#E6EAF0] bg-white px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))]">
          <label htmlFor="board-composer" className="mb-2 block text-sm font-bold">{editing ? "編輯留言" : thread ? "留下回覆" : "留下留言"}</label>
          <p className="mb-2 text-xs text-[#7A7A73]">留言可能送交外部 AI 進行內容審核，請勿填寫個人資料。</p>
          <textarea id="board-composer" rows={2} value={body} onChange={e => setBody(e.target.value)} className={inputClass + " resize-none"} placeholder="請以尊重的方式分享…" maxLength={1000} disabled={busy}/>
          <div className="mt-2 flex items-center gap-3">
            <span className="flex-1 text-xs text-[#7A7A73]">{Array.from(body).length}/500</span>
            {editing && <button type="button" className={actionClass} disabled={busy} onClick={() => { setEditing(null); setBody(""); }}>取消</button>}
            <button type="submit" disabled={busy || !body.trim() || Array.from(body).length > 500} className="min-h-11 rounded-xl bg-[#785AA5] px-5 text-sm font-black text-white disabled:opacity-50">{busy ? "處理中…" : editing ? "儲存" : "送出"}</button>
          </div>
        </form>}
      </div>
    </dialog>
  </>;
}
