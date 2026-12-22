"use client";

import Link from "next/link";
import { Bell, ChevronDown, ChevronUp, Download, ExternalLink, FolderOpen } from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  TRAINING_ACCEPT, TRAINING_BUCKET, TRAINING_UNCLASSIFIED, normalizeTrainingCategory,
  recentTrainingMaterials, sortedTrainingVersions, trainingCategoryOptions, trainingFileInfo,
  trainingFileLabel, trainingLink, trainingMatches, type TrainingMaterial, type TrainingVersion,
} from "@/lib/training/materials";

const inputClass = "mt-1 min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[#D9DEE7] bg-white px-3 py-2 text-base font-medium";
const buttonClass = "inline-flex min-h-11 items-center justify-center rounded-xl border border-[#785AA5]/25 bg-white px-3 text-sm font-bold text-[#785AA5] disabled:opacity-50";
const primaryClass = "min-h-11 rounded-xl bg-[#785AA5] px-4 py-2 text-sm font-black text-white disabled:opacity-50";
const emptyForm = () => ({
  title: "", category: "", trainingDate: new Intl.DateTimeFormat("en-CA", {timeZone:"Asia/Taipei"}).format(new Date()),
  description: "", pinned: false, source: "file", link: "",
});
type EditForm = ReturnType<typeof emptyForm>;

export default function TrainingLibrary({ embedded = false }: { embedded?: boolean }) {
  const { isCoordinator, isAdmin, session } = useAuth();
  const [expanded, setExpanded] = useState(!embedded);
  const [materials, setMaterials] = useState<TrainingMaterial[]>([]);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<EditForm>(emptyForm);
  const [file, setFile] = useState<File | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [preview, setPreview] = useState<{ url: string; title: string } | null>(null);
  const previewUrl = useRef<string | null>(null);
  const editorRef = useRef<HTMLFormElement | null>(null);
  const mountedRef = useRef(false);

  const closePreview = () => {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = null;
    setPreview(null);
  };
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    };
  }, []);
  useEffect(() => {
    if (formOpen && expanded) editorRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [formOpen, expanded, editing]);

  const load = useCallback(async () => {
    if (!isCoordinator) return;
    setLoading(true);
    setError("");
    try {
      const { data, error: readError } = await getSupabaseBrowserClient()
        .from("training_materials")
        .select("id,title,category,training_date,description,pinned,archived,updated_at,training_material_versions(id,version,storage_path,original_filename,mime_type,file_size,external_url,created_at)")
        .order("pinned", { ascending: false })
        .order("training_date", { ascending: false })
        .order("updated_at", { ascending: false });
      if (readError) throw readError;
      setMaterials((data || []) as TrainingMaterial[]);
    } catch {
      setMaterials([]);
      setError("無法載入訓練資料，請稍後重試。");
    } finally {
      setLoading(false);
    }
  }, [isCoordinator]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load, session.user.id]);

  function startEdit(material?: TrainingMaterial) {
    setEditing(material?.id ?? null);
    setForm(material ? { title: material.title, category: material.category === TRAINING_UNCLASSIFIED ? "" : material.category, trainingDate: material.training_date,
      description: material.description, pinned: material.pinned, source: "keep", link: "" } : emptyForm());
    setFile(null);
    setError("");
    setMessage("");
    setExpanded(true);
    setFormOpen(true);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!isAdmin || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    const supabase = getSupabaseBrowserClient();
    let uploadedPath: string | null = null;
    try {
      const title = form.title.trim(), categoryValue = normalizeTrainingCategory(form.category), description = form.description.trim();
      if (!title || !form.trainingDate) throw new Error("請填寫名稱及訓練日期。");
      if (form.source === "keep" && editing) {
        const { error: updateError } = await supabase.from("training_materials")
          .update({ title, category: categoryValue, training_date: form.trainingDate, description, pinned: form.pinned,
            updated_at: new Date().toISOString() }).eq("id", editing).eq("archived", false).select("id").single();
        if (updateError) throw new Error("無法儲存資料。");
      } else {
        let filename: string | null = null;
        let externalUrl: string | null = null;
        if (form.source === "file") {
          if (!file) throw new Error("請選擇檔案。");
          const info = trainingFileInfo(file);
          filename = info.filename;
          const path = session.user.id + "/" + crypto.randomUUID() + "." + info.extension;
          const { error: uploadError } = await supabase.storage.from(TRAINING_BUCKET)
            .upload(path, file, { contentType: info.mime, upsert: false, cacheControl: "0" });
          if (uploadError) throw new Error("檔案上傳失敗，請檢查連線及儲存空間。");
          uploadedPath = path;
        } else {
          externalUrl = trainingLink(form.link);
          if (!externalUrl) throw new Error("請輸入有效的 HTTPS 影片連結。");
        }
        const { error: publishError } = await supabase.rpc("publish_training_material", {
          p_material_id: editing, p_title: title, p_category: categoryValue, p_training_date: form.trainingDate,
          p_description: description, p_pinned: form.pinned, p_storage_path: uploadedPath,
          p_original_filename: filename, p_external_url: externalUrl,
        });
        if (publishError) throw new Error("發布失敗，請重新整理確認資料是否已儲存。");
        uploadedPath = null;
      }
      setFormOpen(false);
      setFile(null);
      setMessage(editing ? "資料已更新。" : "訓練資料已發布。");
      await load();
    } catch (e) {
      if (uploadedPath) {
        // RLS allows removal of unpublished files only, even if a response was interrupted.
        await supabase.storage.from(TRAINING_BUCKET).remove([uploadedPath]).catch(() => undefined);
      }
      setError(e instanceof Error ? e.message : "無法儲存資料。");
    } finally { setBusy(false); }
  }
  async function changeArchive(material: TrainingMaterial) {
    if (!isAdmin || busy || !window.confirm(material.archived ? "重新發布此資料？" : "下架此資料？總招將無法再查閱所有版本。")) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const { error: archiveError } = await getSupabaseBrowserClient().from("training_materials")
        .update({ archived: !material.archived, updated_at: new Date().toISOString() })
        .eq("id", material.id).select("id").single();
      if (archiveError) throw archiveError;
      setMessage(material.archived ? "已重新發布。" : "已下架，保留歷史版本。");
      await load();
    } catch { setError("無法更新發布狀態。"); }
    finally { setBusy(false); }
  }
  async function openFile(version: TrainingVersion, mode: "preview" | "download") {
    if (!version.storage_path || busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const { data, error: downloadError } = await getSupabaseBrowserClient().storage.from(TRAINING_BUCKET).download(version.storage_path);
      if (downloadError || !data) throw downloadError;
      const blob = new Blob([data], { type: version.mime_type || "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      if (mode === "preview") {
        if (!mountedRef.current) { URL.revokeObjectURL(url); return; }
        closePreview();
        previewUrl.current = url;
        setPreview({ url, title: version.original_filename || "預覽" });
      } else {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = version.original_filename || "訓練資料";
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    } catch { setError("無法取得檔案，請確認連線或重新整理。"); }
    finally { setBusy(false); }
  }
  function fileActions(version: TrainingVersion) {
    const link = version.external_url && trainingLink(version.external_url);
    const previewable = version.mime_type === "application/pdf" || version.mime_type?.startsWith("image/");
    return <div className="flex flex-wrap gap-2">
      {link ? <a className={buttonClass} href={link} target="_blank" rel="noopener noreferrer">開啟影片</a> : <>
        {previewable && <button type="button" className={buttonClass} disabled={busy} onClick={() => void openFile(version, "preview")}>查閱</button>}
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void openFile(version, "download")}>下載</button>
      </>}
    </div>;
  }

  if (!isCoordinator) return embedded ? null : <div className="p-6 pt-16 text-center">
    <p className="mb-4 font-bold text-[#F25D6B]">你沒有訓練資料查閱權限。</p><Link href="/" className={buttonClass}>返回主畫面</Link>
  </div>;
  const applicable = materials.filter(m => showArchived ? m.archived : !m.archived);
  const categories = [...new Set(applicable.map(m => m.category))].sort((a,b) => a.localeCompare(b,"zh-TW"));
  const visible = applicable.filter(m => trainingMatches(m, query, category));
  const setField = <K extends keyof EditForm>(key: K, value: EditForm[K]) => setForm(prev => ({ ...prev, [key]: value }));

  const recent = recentTrainingMaterials(materials);
  return <section aria-label="訓練資料與服事資訊" className={embedded ? "mb-5 min-w-0 space-y-3 text-[#1F2937]" : "mx-auto max-w-2xl space-y-4"}>
    {!embedded && <Link href="/" className="inline-flex min-h-11 items-center text-sm font-bold text-[#785AA5]">← 返回主畫面</Link>}
    {embedded && <div className="grid grid-cols-2 items-stretch gap-2.5">
      <div className="flex min-w-0 flex-col rounded-[20px] border border-[#E6EAF0] bg-white p-3 shadow-sm">
        <h3 className="flex min-w-0 items-center gap-1.5 text-sm font-black">
          <FolderOpen aria-hidden="true" className="h-4 w-4 shrink-0 text-[#00A6A6]" />
          訓練資料
        </h3>
        <div className="mt-2 flex-1 divide-y divide-[#E6EAF0]">
          {loading ? <p role="status" className="py-3 text-xs text-[#64645F]">載入中…</p> :
            recent.length === 0 ? <p className="py-3 text-xs leading-relaxed text-[#64645F]">{error ? "暫時無法讀取" : "尚未發布資料"}</p> :
              recent.map(({ material, version }) => {
                const link = version.external_url && trainingLink(version.external_url);
                return <div key={material.id} className="flex min-w-0 items-center gap-1 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 break-words text-xs font-bold leading-relaxed" title={material.title}>{material.title}</p>
                    <p className="mt-0.5 break-words text-[11px] leading-4 text-[#64645F]">{material.pinned ? "置頂 · " : ""}{material.training_date.slice(5).replace("-", "/")} · {trainingFileLabel(version)}</p>
                  </div>
                  {link ? <a aria-label={"開啟影片：" + material.title} href={link} target="_blank" rel="noopener noreferrer" className="flex min-h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#F3EEFF] text-[#785AA5]"><ExternalLink aria-hidden="true" className="h-4 w-4" /></a> :
                    <button type="button" disabled={busy || !version.storage_path} aria-label={"下載：" + material.title} onClick={() => void openFile(version, "download")} className="flex min-h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#00B8B8]/10 text-[#007F80] disabled:opacity-50"><Download aria-hidden="true" className="h-4 w-4" /></button>}
                </div>;
              })}
        </div>
        <button type="button" aria-controls="training-library-details" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}
          className="mt-1 flex min-h-11 w-full items-center justify-center gap-1 rounded-xl text-xs font-black text-[#007F80]">
          {expanded ? "收起資料" : "展開全部"}{expanded ? <ChevronUp aria-hidden="true" className="h-3.5 w-3.5" /> : <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />}
        </button>
      </div>
      <div className="flex min-w-0 flex-col rounded-[20px] border border-[#E6EAF0] bg-white p-3 shadow-sm" aria-label="服事公告（尚未啟用）">
        <h3 className="flex min-w-0 items-center gap-1.5 text-sm font-black">
          <Bell aria-hidden="true" className="h-4 w-4 shrink-0 text-[#F25D6B]" />服事公告
        </h3>
        <p className="mt-2 py-3 text-xs leading-relaxed text-[#64645F]">尚未啟用</p>
      </div>
    </div>}
    {error && <div role="alert" className="rounded-xl bg-[#FFF2F4] p-3 text-sm font-bold text-[#B72C42]">{error}</div>}
    {message && <div role="status" className="rounded-xl bg-[#E7F8F7] p-3 text-sm font-bold text-[#007F80]">{message}</div>}
    <div id={embedded ? "training-library-details" : undefined} hidden={embedded && !expanded} className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {embedded ? <h3 className="text-lg font-black">全部訓練資料</h3> : <h1 className="text-2xl font-black">訓練資料</h1>}
        {isAdmin && !formOpen && <button className={primaryClass} type="button" onClick={() => startEdit()}>＋ 新增資料</button>}
      </div>
      {isAdmin && formOpen && <form ref={editorRef} onSubmit={submit} className="scroll-mt-40 space-y-3 rounded-[24px] border border-[#E6EAF0] bg-white p-4 shadow-sm">
        <h2 className="text-lg font-black">{editing ? "編輯資料" : "新增訓練資料"}</h2>
        <label className="block text-sm font-bold">資料名稱<input className={inputClass} required maxLength={120} value={form.title} onChange={e => setField("title", e.target.value)} /></label>
        <div className={embedded ? "grid gap-3" : "grid gap-3 sm:grid-cols-2"}>
          <label className="block text-sm font-bold">分類（選填）
            <select className={inputClass} value={form.category} onChange={e => setField("category", e.target.value)}>
              <option value="">{TRAINING_UNCLASSIFIED}</option>
              {trainingCategoryOptions(materials.find(m => m.id === editing)?.category).map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label className="block min-w-0 text-sm font-bold">訓練日期<input className={inputClass} type="date" required value={form.trainingDate} onChange={e => setField("trainingDate", e.target.value)} /></label>
        </div>
        <label className="block text-sm font-bold">說明（選填）<textarea className={inputClass} rows={3} maxLength={1000} value={form.description} onChange={e => setField("description", e.target.value)} /></label>
        <label className="flex min-h-11 items-center gap-2 text-sm font-bold"><input type="checkbox" checked={form.pinned} onChange={e => setField("pinned",e.target.checked)} />置頂資料</label>
        <label className="block text-sm font-bold">資料來源<select className={inputClass} value={form.source} onChange={e => { setField("source", e.target.value); setFile(null); }}>
          {editing && <option value="keep">保留現有檔案／連結</option>}<option value="file">{editing ? "上傳新版本" : "上傳檔案"}</option><option value="link">影片連結</option>
        </select></label>
        {form.source === "file" && <label className="block text-sm font-bold">檔案<input key={String(editing)} type="file" className={inputClass + " file:mr-2 file:rounded-lg file:border-0 file:bg-[#F3EEFF] file:px-2 file:py-1 file:text-[#785AA5]"} required accept={TRAINING_ACCEPT} onChange={e => setFile(e.target.files?.[0] ?? null)} />
          <span className="mt-1 block text-xs font-medium text-[#64645F]">PDF、Excel、Word、PPT、圖片、CSV，每份最多 25 MB。</span>
        </label>}
        {form.source === "link" && <label className="block text-sm font-bold">影片網址<input type="url" required className={inputClass} placeholder="https://" maxLength={2000} value={form.link} onChange={e => setField("link", e.target.value)} /></label>}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className={buttonClass} disabled={busy} onClick={() => setFormOpen(false)}>取消</button>
          <button type="submit" className={primaryClass} disabled={busy}>{busy ? "處理中…" : editing ? "儲存" : "發布"}</button>
        </div>
      </form>}
      <div className={embedded ? "grid gap-2" : "grid gap-2 sm:grid-cols-[1fr_180px]"}>
        <input aria-label="搜尋訓練資料" type="search" className={inputClass} placeholder="搜尋名稱、日期或關鍵字" value={query} onChange={e => setQuery(e.target.value)} />
        <select aria-label="依分類篩選" className={inputClass} value={category} onChange={e => setCategory(e.target.value)}>
          <option value="">所有分類</option>{categories.map(c => <option key={c}>{c}</option>)}
        </select>
      </div>
      {isAdmin && <button type="button" className="min-h-11 text-sm font-bold text-[#785AA5]" onClick={() => {setShowArchived(v=>!v);setCategory("");setHistoryId(null);}}>{showArchived ? "返回發布中資料" : "查看已下架資料"}</button>}
      {loading ? <p role="status" className="py-8 text-center text-sm text-[#64645F]">正在載入資料…</p> :
        !visible.length ? <div className="rounded-[24px] border border-[#E6EAF0] bg-white p-8 text-center text-sm text-[#64645F]">
          {error ? <button className={buttonClass} type="button" onClick={() => void load()}>重新載入</button> : query || category ? "沒有符合的資料。" : showArchived ? "尚無下架資料。" : "尚未發布訓練資料。"}
        </div> : visible.map(material => {
          const versions = sortedTrainingVersions(material.training_material_versions);
          const latest = versions[0];
          return <article key={material.id} className="space-y-3 rounded-[24px] border border-[#E6EAF0] bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-[#64645F]">
              {material.pinned && <span className="rounded-full bg-[#F3EEFF] px-2 py-1 text-[#785AA5]">置頂</span>}
              <span>{material.training_date}</span><span>·</span><span className="break-all">{material.category}</span>
            </div>
            <h2 className="break-words text-lg font-black">{material.title}</h2>
            {material.description && <p className="whitespace-pre-wrap break-words text-sm text-[#64645F]">{material.description}</p>}
            {latest && <div className="rounded-xl bg-[#F3EEFF]/50 p-3">
              <p className="break-all text-sm font-bold text-[#785AA5]">{trainingFileLabel(latest)} · 版本 {latest.version}（最新版）</p>
              {latest.original_filename && <p className="my-1 break-all text-xs text-[#64645F]">{latest.original_filename}</p>}
              <div className="mt-2">{fileActions(latest)}</div>
            </div>}
            {versions.length > 1 && <button className="min-h-11 text-sm font-bold text-[#785AA5]" type="button" aria-expanded={historyId === material.id} onClick={() => setHistoryId(historyId === material.id ? null : material.id)}>
              {historyId === material.id ? "收起歷史版本" : "查看歷史版本（" + (versions.length - 1) + "）"}
            </button>}
            {historyId === material.id && versions.slice(1).map(version => <div key={version.id} className="space-y-2 border-t border-[#E6EAF0] pt-3">
              <p className="break-all text-sm font-bold">版本 {version.version} · {version.original_filename || "影片連結"}</p>
              <p className="text-xs text-[#64645F]">{new Date(version.created_at).toLocaleDateString("zh-TW", {timeZone:"Asia/Taipei"})}</p>
              {fileActions(version)}
            </div>)}
            {isAdmin && <div className="flex flex-wrap gap-2 border-t border-[#E6EAF0] pt-3">
              {!material.archived && <button className={buttonClass} type="button" disabled={busy} onClick={() => startEdit(material)}>編輯／更新版本</button>}
              <button className={buttonClass} type="button" disabled={busy} onClick={() => void changeArchive(material)}>{material.archived ? "重新發布" : "下架"}</button>
            </div>}
          </article>;
        })}
      <p className="px-1 text-xs text-[#64645F]">Office 文件可下載後，使用手機或電腦的相容應用程式開啟。</p>
    </div>
    {preview && <div role="dialog" aria-modal="true" aria-label={preview.title} className="fixed inset-0 z-[100] flex flex-col gap-3 bg-[#FFF9F3] p-3 pt-[max(12px,env(safe-area-inset-top))]">
      <div className="flex items-center justify-between gap-2"><h2 className="min-w-0 break-all text-sm font-bold">{preview.title}</h2><button type="button" className={buttonClass} onClick={closePreview}>關閉</button></div>
      <iframe className="min-h-0 flex-1 rounded-xl border bg-white" title={preview.title} src={preview.url} />
      <a href={preview.url} target="_blank" rel="noopener noreferrer" className={buttonClass}>以新視窗開啟</a>
    </div>}
  </section>;
}
