"use client";

import Link from "next/link";
import { ArrowLeft, ChevronRight, Download, ExternalLink, File, FileText, FileSpreadsheet, Folder, FolderOpen, Image, Info, LayoutGrid, List, Presentation, Video } from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import TrainingImageThumbnail from "@/components/training/TrainingImageThumbnail";
import { openTrainingPreviewWindow, closeBlankTrainingPreviewWindow, showTrainingPreviewWindow, retainTrainingPreviewUrl } from "@/lib/training/file-preview";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  TRAINING_ACCEPT, TRAINING_BUCKET, TRAINING_UNCLASSIFIED, normalizeTrainingCategory,
  sortedTrainingVersions, trainingCategoryOptions, trainingFileInfo, trainingFileKind,
  trainingFileLabel, trainingLink, trainingFileOpenMode, trainingBrowseMaterials, trainingFolders, trainingFolderName, trainingYears, trainingViewPreference,
  type TrainingBrowseScope, type TrainingMaterial, type TrainingSort, type TrainingVersion, type TrainingViewMode,
} from "@/lib/training/materials";

const inputClass = "mt-1 min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[#D9DEE7] bg-white px-3 py-2 text-base font-medium";
const buttonClass = "inline-flex min-h-11 items-center justify-center rounded-xl border border-[#785AA5]/25 bg-white px-3 text-sm font-bold text-[#785AA5] disabled:opacity-50";
const primaryClass = "min-h-11 rounded-xl bg-[#785AA5] px-4 py-2 text-sm font-black text-white disabled:opacity-50";
const emptyForm = () => ({
  title: "", category: "", trainingDate: new Intl.DateTimeFormat("en-CA", {timeZone:"Asia/Taipei"}).format(new Date()),
  description: "", pinned: false, source: "file", link: "",
});
type EditForm = ReturnType<typeof emptyForm>;

export default function TrainingLibrary({ embedded = false, announcementCard }: { embedded?: boolean; announcementCard?: ReactNode }) {
  const { isCoordinator, isAdmin, session } = useAuth();
  const [expanded, setExpanded] = useState(!embedded);
  const [materials, setMaterials] = useState<TrainingMaterial[]>([]);
  const [folderNames, setFolderNames] = useState<string[]>([]);
  const [folderEditor, setFolderEditor] = useState<{ original: string | null; name: string } | null>(null);
  const folderSaving = useRef(false);
  const loadVersion = useRef(0);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<TrainingBrowseScope>({ kind: "folders" });
  const [year, setYear] = useState("");
  const [sort, setSort] = useState<TrainingSort>("updated");
  const [viewMode, setViewMode] = useState<TrainingViewMode>("details");
  const [selectedId, setSelectedId] = useState<string | null>(null);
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
  const previewCloseRef = useRef<HTMLButtonElement | null>(null);
  const previewTrigger = useRef<HTMLElement | null>(null);
  const editorRef = useRef<HTMLFormElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const listScroll = useRef(0);
  const detailBackRef = useRef<HTMLButtonElement | null>(null);
  const restoreListScroll = useRef(false);
  const viewKey = "training-library-view:" + session.user.id;
  const mountedRef = useRef(false);

  const closePreview = () => {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = null;
    setPreview(null);
    const trigger = previewTrigger.current;
    previewTrigger.current = null;
    if (trigger) window.requestAnimationFrame(() => trigger.isConnected && trigger.focus());
  };
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    };
  }, []);
  useEffect(() => {
    if (preview) previewCloseRef.current?.focus();
  }, [preview]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try { setViewMode(trainingViewPreference(window.localStorage.getItem(viewKey))); }
      catch { setViewMode("details"); }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [viewKey]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (embedded && expanded && dialog && !dialog.open) dialog.showModal();
  }, [embedded, expanded]);
  useEffect(() => {
    if (formOpen && expanded) editorRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [formOpen, expanded, editing]);

  useEffect(() => {
    if (!expanded) return;
    if (selectedId && !formOpen) {
      if (embedded) dialogRef.current?.scrollTo({ top: 0 });
      else window.scrollTo({ top: 0 });
      detailBackRef.current?.focus({ preventScroll: true });
    } else if (restoreListScroll.current) {
      restoreListScroll.current = false;
      if (embedded) dialogRef.current?.scrollTo({ top: listScroll.current });
      else window.scrollTo({ top: listScroll.current });
    }
  }, [embedded, expanded, selectedId, formOpen]);

  const load = useCallback(async () => {
    if (!isCoordinator) return;
    const request = ++loadVersion.current;
    setLoading(true);
    setError("");
    try {
      const db = getSupabaseBrowserClient();
      const [{ data, error: readError }, { data: catalog, error: folderError }] = await Promise.all([db
        .from("training_materials")
        .select("id,title,category,training_date,description,pinned,archived,updated_at,training_material_versions(id,version,storage_path,original_filename,mime_type,file_size,external_url,created_at)")
        .order("pinned", { ascending: false })
        .order("training_date", { ascending: false })
        .order("updated_at", { ascending: false }),
        db.from("training_folders").select("name").order("sort_order").order("name")]);
      if (readError || folderError) throw readError || folderError;
      if (request !== loadVersion.current) return;
      setMaterials((data || []) as TrainingMaterial[]);
      setFolderNames((catalog || []).map(row => row.name));
    } catch {
      if (request !== loadVersion.current) return;
      setMaterials([]);
      setFolderNames([]);
      setError("無法載入資料，請稍後重試。");
    } finally {
      if (request === loadVersion.current) setLoading(false);
    }
  }, [isCoordinator]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load, session.user.id]);

  function changeView(mode: TrainingViewMode) {
    setViewMode(mode);
    try { window.localStorage.setItem(viewKey, mode); } catch { /* private mode/storage blocked */ }
  }
  function openScope(next: TrainingBrowseScope) {
    setScope(next);
    setSelectedId(null);
    setHistoryId(null);
    setQuery("");
    setYear("");
    restoreListScroll.current = false;
    if (embedded) dialogRef.current?.scrollTo({ top: 0 });
    else window.scrollTo({ top: 0 });
  }
  function selectMaterial(id: string) {
    listScroll.current = embedded ? dialogRef.current?.scrollTop ?? 0 : window.scrollY;
    setSelectedId(id);
    setHistoryId(null);
  }
  function returnToList() {
    restoreListScroll.current = true;
    setSelectedId(null);
    setHistoryId(null);
  }
  function closeLibrary() {
    if (busy) return;
    closePreview();
    dialogRef.current?.close();
    setExpanded(false);
  }
  function startFolderEdit(original: string | null = null) {
    if (!isAdmin || busy) return;
    setFolderEditor({ original, name: original ?? "" });
    setMessage("");
    setError("");
    dialogRef.current?.scrollTo({ top: 0 });
  }
  async function saveFolder(event: FormEvent) {
    event.preventDefault();
    if (!isAdmin || !folderEditor || busy || folderSaving.current) return;
    folderSaving.current = true;
    setBusy(true);
    setError("");
    try {
      const name = trainingFolderName(folderEditor.name), original = folderEditor.original;
      if (name === original) { setFolderEditor(null); return; }
      const db = getSupabaseBrowserClient();
      const result = original
        ? await db.from("training_folders").update({ name }).eq("name", original).select("name").single()
        : await db.from("training_folders").insert({ name }).select("name").single();
      if (result.error || !result.data) throw new Error(result.error?.code === "23505" ? "已有同名資料夾。" : "無法儲存資料夾，請重新整理後再試。");
      setFolderEditor(null);
      openScope(original ? { kind: "category", category: name } : { kind: "folders" });
      setMessage(original ? "資料夾已重新命名。" : "已新增資料夾。");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "無法儲存資料夾。");
    } finally { folderSaving.current = false; setBusy(false); }
  }
  function startEdit(material?: TrainingMaterial) {
    setEditing(material?.id ?? null);
    setForm(material ? { title: material.title, category: material.category === TRAINING_UNCLASSIFIED ? "" : material.category, trainingDate: material.training_date,
      description: material.description, pinned: material.pinned, source: "keep", link: "" } : { ...emptyForm(), category: scope.kind === "category" && scope.category !== TRAINING_UNCLASSIFIED && trainingCategoryOptions(undefined, folderNames).includes(scope.category) ? scope.category : "" });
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
      setShowArchived(false);
      openScope(categoryValue === TRAINING_UNCLASSIFIED ? { kind: "folders" } : { kind: "category", category: categoryValue });
      setMessage(editing ? "資料已更新。" : "資料已發布。");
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
      setSelectedId(null);
      setHistoryId(null);
      setMessage(material.archived ? "已重新發布。" : "已下架，保留歷史版本。");
      await load();
    } catch { setError("無法更新發布狀態。"); }
    finally { setBusy(false); }
  }
  async function openFile(version: TrainingVersion, mode: "preview" | "download") {
    if (!version.storage_path || busy) return;
    const trigger = mode === "preview" && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Open before awaiting storage, while browser user activation is valid.
    const popup = mode === "preview" ? openTrainingPreviewWindow() : null;
    setBusy(true); setError(""); setMessage("");
    try {
      const { data, error: downloadError } = await getSupabaseBrowserClient().storage.from(TRAINING_BUCKET).download(version.storage_path);
      if (downloadError || !data) throw downloadError;
      const blob = new Blob([data], { type: version.mime_type || "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      if (mode === "preview") {
        if (!mountedRef.current) {
          closeBlankTrainingPreviewWindow(popup);
          URL.revokeObjectURL(url);
          return;
        }
        const result = showTrainingPreviewWindow(popup, url);
        if (result === "opened" && popup) {
          retainTrainingPreviewUrl(popup, url);
          return;
        }
        if (result === "cancelled") {
          URL.revokeObjectURL(url);
          return;
        }
        // Popup blocked or navigation failed: keep the existing inline preview.
        closePreview();
        previewTrigger.current = trigger;
        previewUrl.current = url;
        setPreview({ url, title: version.original_filename || "預覽" });
      } else {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = version.original_filename || "資料";
        (dialogRef.current?.open ? dialogRef.current : document.body).append(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    } catch {
      closeBlankTrainingPreviewWindow(popup);
      if (mountedRef.current) setError("無法取得檔案，請確認連線或重新整理。");
    } finally { if (mountedRef.current) setBusy(false); }
  }
  function fileActions(version: TrainingVersion) {
    const link = version.external_url && trainingLink(version.external_url);
    const previewable = trainingFileOpenMode(version) === "preview";
    return <div className="flex flex-wrap gap-2 [&>button]:flex-1 [&>a]:w-full">
      {link ? <a className={buttonClass} href={link} target="_blank" rel="noopener noreferrer">開啟影片</a> : <>
        {previewable && <button type="button" className={buttonClass} disabled={busy} onClick={() => void openFile(version, "preview")}>查閱<ExternalLink aria-hidden="true" className="ml-1 h-3.5 w-3.5" /></button>}
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void openFile(version, "download")}>下載</button>
      </>}
    </div>;
  }

  if (!isCoordinator) return embedded ? null : <div className="p-6 pt-16 text-center">
    <p className="mb-4 font-bold text-[#F25D6B]">你沒有資料查閱權限。</p><Link href="/" className={buttonClass}>返回</Link>
  </div>;
  const applicable = materials.filter(m => m.archived === showArchived && m.training_material_versions.length > 0);
  const folders = trainingFolders(applicable, folderNames, isAdmin);
  const years = trainingYears(applicable);
  const visible = trainingBrowseMaterials(materials, { scope, query, year, sort, archived: showArchived });
  const selected = applicable.find(m => m.id === selectedId);
  const showFolders = scope.kind === "folders" && !query.trim() && !year;
  const scopeTitle = scope.kind === "category" ? scope.category : "搜尋結果";
  const rootFiles = visible.filter(m => normalizeTrainingCategory(m.category) === TRAINING_UNCLASSIFIED);
  const totalPublished = materials.filter(m => !m.archived && m.training_material_versions.length > 0).length;
  const atRoot = !folderEditor && !formOpen && !selected && showFolders;
  const pageTitle = folderEditor ? (folderEditor.original ? "重新命名資料夾" : "新增資料夾") : formOpen ? (editing ? "編輯資料" : "新增資料") : selected ? "檔案資訊" : showFolders ? "資料庫" : scopeTitle;
  function goBack() {
    if (busy) return;
    if (folderEditor) setFolderEditor(null);
    else if (formOpen) setFormOpen(false);
    else if (selected) returnToList();
    else if (!showFolders) openScope({ kind: "folders" });
    else closeLibrary();
  }
  const setField = <K extends keyof EditForm>(key: K, value: EditForm[K]) => setForm(prev => ({ ...prev, [key]: value }));

  function renderBrowseControls() {
    return <div className="flex flex-wrap items-center justify-between gap-2">
              <div role="group" aria-label="檔案檢視模式" className="inline-flex min-w-0 rounded-xl border border-[#D9DEE7] bg-white p-1">
                {([{ mode: "icons", label: "縮圖", Icon: LayoutGrid }, { mode: "details", label: "清單", Icon: List }] as const).map(({ mode, label, Icon }) =>
                  <button key={mode} type="button" aria-pressed={viewMode === mode} onClick={() => changeView(mode)} className={"flex min-h-11 items-center gap-1 rounded-lg px-3 text-sm font-bold " + (viewMode === mode ? "bg-[#F3EEFF] text-[#785AA5]" : "text-[#64645F]")}><Icon aria-hidden="true" className="h-4 w-4 shrink-0" />{label}</button>)}
              </div>
              <select aria-label="檔案排序" className="min-h-11 min-w-0 rounded-xl border border-[#D9DEE7] bg-white px-2 text-sm font-medium" value={sort} onChange={e => setSort(e.target.value as TrainingSort)}>
                <option value="updated">最新更新</option><option value="date">訓練日期</option><option value="name">名稱</option>
              </select>
            </div>;
  }
  const libraryContent = <div className="mx-auto min-w-0 max-w-3xl space-y-3">
    <div className="sticky top-[env(safe-area-inset-top)] z-10 -mx-4 flex min-h-14 items-center gap-2 border-b border-[#E6EAF0] bg-[#FFF9F3] px-4 py-2">
      {embedded || !atRoot ? <button ref={detailBackRef} type="button" className={buttonClass + " shrink-0"} disabled={busy} onClick={goBack}><ArrowLeft aria-hidden="true" className="mr-1 h-4 w-4" />返回</button> :
        <Link href="/" className={buttonClass + " shrink-0"}><ArrowLeft aria-hidden="true" className="mr-1 h-4 w-4" />返回</Link>}
      <h1 id="training-library-title" className="min-w-0 flex-1 truncate text-lg font-black">{pageTitle}</h1>
      {isAdmin && !folderEditor && !formOpen && !selected && !showArchived && <button className={primaryClass + " shrink-0"} type="button" disabled={busy || loading || !!error && folderNames.length === 0} onClick={() => startEdit()}>＋ 新增資料</button>}
    </div>
    {isAdmin && atRoot && <div role="group" aria-label="資料狀態" className="grid grid-cols-2 rounded-xl border border-[#E6EAF0] bg-white p-1">
      {([{ archived: false, label: "已發布" }, { archived: true, label: "已下架" }] as const).map(({archived, label}) => <button key={label} type="button" aria-pressed={showArchived === archived} disabled={busy} onClick={() => { setShowArchived(archived); openScope({ kind: "folders" }); }} className={"min-h-11 rounded-lg text-sm font-bold " + (showArchived === archived ? "bg-[#F3EEFF] text-[#785AA5]" : "text-[#64645F]")}>{label}</button>)}
    </div>}
    {isAdmin && atRoot && !showArchived && !loading && <button type="button" className={buttonClass + " w-full gap-2"} disabled={busy || !!error && folderNames.length === 0} onClick={() => startFolderEdit()}>＋ 新增資料夾</button>}
    {isAdmin && !folderEditor && !formOpen && !selected && scope.kind === "category" && scope.category !== TRAINING_UNCLASSIFIED && !showArchived && <button type="button" className={buttonClass + " w-full"} disabled={busy || loading} onClick={() => startFolderEdit(scope.category)}>重新命名資料夾</button>}
    {error && <div role="alert" className="rounded-xl bg-[#FFF2F4] p-3 text-sm font-bold text-[#B72C42]">{error}</div>}
    {message && <div role="status" className="rounded-xl bg-[#E7F8F7] p-3 text-sm font-bold text-[#007F80]">{message}</div>}
    {isAdmin && folderEditor && <form className="space-y-4 rounded-2xl border border-[#E6EAF0] bg-white p-4" onSubmit={saveFolder}>
      <label className="block text-sm font-bold">資料夾名稱<input className={inputClass} value={folderEditor.name} required maxLength={60} onChange={event => setFolderEditor(previous => previous ? { ...previous, name: event.target.value } : previous)} /></label>
      <div className="grid grid-cols-2 gap-2"><button type="button" className={buttonClass} disabled={busy} onClick={() => setFolderEditor(null)}>取消</button><button type="submit" className={primaryClass} disabled={busy}>{busy ? "儲存中…" : "儲存"}</button></div>
    </form>}
      {isAdmin && !folderEditor && formOpen && <form ref={editorRef} onSubmit={submit} className="scroll-mt-20 space-y-3 rounded-[24px] border border-[#E6EAF0] bg-white p-4 shadow-sm">

        <label className="block text-sm font-bold">資料名稱<input className={inputClass} required maxLength={120} value={form.title} onChange={e => setField("title", e.target.value)} /></label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-bold">分類（選填）
            <select className={inputClass} value={form.category} onChange={e => setField("category", e.target.value)}>
              <option value="">{TRAINING_UNCLASSIFIED}</option>
              {trainingCategoryOptions(materials.find(m => m.id === editing)?.category, folderNames).map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label className="block min-w-0 text-sm font-bold">訓練日期<input className={inputClass} type="date" required value={form.trainingDate} onChange={e => setField("trainingDate", e.target.value)} /></label>
        </div>
        <label className="block text-sm font-bold">說明（選填）<textarea className={inputClass} rows={3} maxLength={1000} value={form.description} onChange={e => setField("description", e.target.value)} /></label>
        <label className="flex min-h-11 items-center gap-2 text-sm font-bold"><input type="checkbox" checked={form.pinned} onChange={e => setField("pinned",e.target.checked)} />置頂資料</label>
        <label className="block text-sm font-bold">資料來源<select className={inputClass} value={form.source} onChange={e => { setField("source", e.target.value); setFile(null); }}>
          {editing && <option value="keep">保留現有檔案／連結</option>}<option value="file">{editing ? "上傳新版本" : "上傳檔案"}</option><option value="link">影片連結</option>
        </select></label>
        {form.source === "file" && <label className="block text-sm font-bold">檔案<input key={String(editing)} type="file" className={inputClass + " file:mr-2 file:rounded-lg file:border-0 file:bg-[#F3EEFF] file:px-2 file:py-1 file:text-[#785AA5]"} required={!file} accept={TRAINING_ACCEPT} onChange={e => setFile(e.target.files?.[0] ?? null)} />
          {file && <span className="mt-1 block break-all text-xs font-bold text-[#007F80]">已選擇：{file.name}</span>}
          <span className="mt-1 block text-xs font-medium text-[#64645F]">PDF、Excel、Word、PPT、圖片、CSV，每份最多 25 MB。</span>
        </label>}
        {form.source === "link" && <label className="block text-sm font-bold">影片網址<input type="url" required className={inputClass} placeholder="https://" maxLength={2000} value={form.link} onChange={e => setField("link", e.target.value)} /></label>}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className={buttonClass} disabled={busy} onClick={() => setFormOpen(false)}>取消</button>
          <button type="submit" className={primaryClass} disabled={busy}>{busy ? "處理中…" : editing ? "儲存" : "發布"}</button>
        </div>
      </form>}
    {!folderEditor && !formOpen && <>
      {showArchived && <p className="rounded-xl bg-[#F3EEFF] p-3 text-sm font-bold text-[#785AA5]">已下架資料（僅管理員可見）</p>}
      {!selected && <>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <input aria-label="搜尋資料" type="search" className={inputClass} placeholder="搜尋檔案" value={query} onChange={e => setQuery(e.target.value)} />
          <select aria-label="依年份篩選" className={inputClass + " sm:max-w-36"} value={year} onChange={e => setYear(e.target.value)}>
            <option value="">所有年份</option>{years.map(y => <option key={y} value={y}>{y} 年</option>)}
          </select>
        </div>
        {loading ? <p role="status" className="py-8 text-center text-sm text-[#64645F]">正在載入資料…</p> :
          error && !applicable.length ? <div className="rounded-[20px] border border-[#E6EAF0] bg-white p-5 text-center"><button className={buttonClass} type="button" onClick={() => void load()}>重新載入</button></div> :
          showFolders ? <>
            {folders.length > 0 && <div className="divide-y divide-[#E6EAF0] overflow-hidden rounded-[20px] border border-[#E6EAF0] bg-white" aria-label="分類資料夾">
              {folders.map(folder => <button key={folder.category} type="button" onClick={() => openScope({ kind: "category", category: folder.category })}
                className="flex min-h-14 w-full min-w-0 items-center gap-3 px-4 py-3 text-left">
                <Folder aria-hidden="true" className="h-6 w-6 shrink-0 fill-[#00B8B8]/10 text-[#008C8C]" />
                <span className="min-w-0 flex-1 break-words font-bold">{folder.category}</span>
                <span className="shrink-0 text-sm text-[#64645F]">{folder.count}</span>
                <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0 text-[#785AA5]" />
              </button>)}
            </div>}
            {rootFiles.length > 0 && <><h2 className="text-sm font-bold text-[#64645F]">檔案</h2>{renderBrowseControls()}<TrainingMaterialList items={rootFiles} viewMode={viewMode} busy={busy} isAdmin={isAdmin} onInfo={selectMaterial} onOpen={(version, mode) => void openFile(version, mode)} /></>}
            {!folders.length && !rootFiles.length && <p className="rounded-[20px] border border-[#E6EAF0] bg-white p-8 text-center text-sm text-[#64645F]">尚無資料。</p>}
          </> : <>
            <p className="text-sm font-medium text-[#64645F]">{visible.length} 份資料</p>
            {renderBrowseControls()}
            {!visible.length ? <div className="rounded-[20px] border border-[#E6EAF0] bg-white p-8 text-center text-sm text-[#64645F]">{query.trim() || year ? "沒有符合的資料。" : "尚無資料。"}</div> :
              <TrainingMaterialList items={visible} viewMode={viewMode} busy={busy} isAdmin={isAdmin} onInfo={selectMaterial} onOpen={(version, mode) => void openFile(version, mode)} />}
          </>}
      </>}
      {selected && (() => {
          const material = selected;
          const versions = sortedTrainingVersions(material.training_material_versions);
          const latest = versions[0];
          return <>
            <article key={material.id} className="space-y-3 rounded-[24px] border border-[#E6EAF0] bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-[#64645F]">
              {material.pinned && <span className="rounded-full bg-[#F3EEFF] px-2 py-1 text-[#785AA5]">置頂</span>}
              <span>{material.training_date}</span><span>·</span><span className="break-all">{normalizeTrainingCategory(material.category)}</span>
            </div>
            <h2 className="break-words text-lg font-black">{material.title}</h2>
            {material.description && <p className="whitespace-pre-wrap break-words text-sm text-[#64645F]">{material.description}</p>}
            {latest && <div className="rounded-xl bg-[#F3EEFF]/50 p-3">
              <p className="break-all text-sm font-bold text-[#785AA5]">{trainingFileLabel(latest)} · 版本 {latest.version}（最新版）</p>
              {latest.original_filename && <p className="my-1 break-all text-xs text-[#64645F]">{latest.original_filename}</p>}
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
          </article></>;
        })()}
    </>}
  </div>;
  const filePreview = preview && <div role="dialog" aria-modal="true" aria-label={preview.title} className="fixed inset-0 z-[100] flex flex-col gap-3 bg-[#FFF9F3] p-3 pt-[max(12px,env(safe-area-inset-top))]">
      <div className="flex items-center justify-between gap-2"><h2 className="min-w-0 break-all text-sm font-bold">{preview.title}</h2><button ref={previewCloseRef} type="button" className={buttonClass} onClick={closePreview}>關閉</button></div>
      <iframe className="min-h-0 flex-1 rounded-xl border bg-white" title={preview.title} src={preview.url} />
      <a href={preview.url} target="_blank" rel="noopener noreferrer" className={buttonClass}>以新視窗開啟</a>
    </div>;
  return <section aria-label="資料庫與服事資訊" className={embedded ? "mb-5 min-w-0 text-[#1F2937]" : "mx-auto max-w-3xl"}>
    {embedded ? <>
      <div className={announcementCard ? "grid grid-cols-2 items-stretch gap-2.5" : "grid grid-cols-1"}>
        <button type="button" aria-haspopup="dialog" aria-expanded={expanded} onClick={() => { setExpanded(true); if (!formOpen && !loading) void load(); }}
          className="flex min-h-[76px] min-w-0 flex-col items-start justify-center gap-1.5 rounded-[20px] border border-[#E6EAF0] bg-white p-3 text-left shadow-sm">
          <span className="flex w-full items-center gap-1.5 text-sm font-black"><FolderOpen aria-hidden="true" className="h-5 w-5 shrink-0 text-[#00A6A6]" />資料庫<ChevronRight aria-hidden="true" className="ml-auto h-4 w-4 shrink-0 text-[#007F80]" /></span>
          <span className="text-xs text-[#64645F]">{loading ? "載入中…" : error && !totalPublished ? "點入查看" : totalPublished + " 份資料"}</span>

        </button>
        {announcementCard}
      </div>
      <dialog ref={dialogRef} aria-labelledby="training-library-title" onCancel={event => { event.preventDefault(); if (preview) closePreview(); else goBack(); }} onClose={() => setExpanded(false)}
        className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none overflow-y-auto overscroll-contain border-0 bg-[#FFF9F3] px-4 pb-[max(24px,env(safe-area-inset-bottom))] pt-[max(16px,env(safe-area-inset-top))] text-[#1F2937]">
        {expanded && <><div inert={!!preview}>{libraryContent}</div>{filePreview}</>}
      </dialog>
    </> : <><div inert={!!preview}>{libraryContent}</div>{filePreview}</>}
  </section>;
}

function FileKindIcon({ version, large }: { version?: TrainingVersion; large: boolean }) {
  const kind = trainingFileKind(version);
  const { Icon, color } = {
    pdf: { Icon: FileText, color: "text-[#F25D6B]" },
    spreadsheet: { Icon: FileSpreadsheet, color: "text-[#007F80]" },
    document: { Icon: FileText, color: "text-[#785AA5]" },
    presentation: { Icon: Presentation, color: "text-[#B45309]" },
    image: { Icon: Image, color: "text-[#785AA5]" },
    video: { Icon: Video, color: "text-[#785AA5]" },
    other: { Icon: File, color: "text-[#64645F]" },
  }[kind];
  return <Icon aria-hidden="true" className={color + (large ? " h-12 w-12 shrink-0" : " h-8 w-8 shrink-0")} />;
}

function TrainingMaterialList({ items, viewMode, busy, isAdmin, onInfo, onOpen }: {
  items: TrainingMaterial[];
  viewMode: TrainingViewMode;
  busy: boolean;
  isAdmin: boolean;
  onInfo: (id: string) => void;
  onOpen: (version: TrainingVersion, mode: "preview" | "download") => void;
}) {
  const icons = viewMode === "icons";
  return <div className={icons ? "grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4" : "divide-y divide-[#E6EAF0] overflow-hidden rounded-[20px] border border-[#E6EAF0] bg-white"} aria-label={icons ? "縮圖檢視" : "詳細資訊檢視"}>
    {items.map(material => {
      const version = sortedTrainingVersions(material.training_material_versions)[0];
      if (!version) return null;
      const mode = trainingFileOpenMode(version);
      const link = mode === "link" && version.external_url ? trainingLink(version.external_url) : null;
      const showInfo = isAdmin || material.training_material_versions.length > 1 || !!material.description;
      const canDownload = !!version.storage_path && !version.external_url;
      const actionLabel = (mode === "download" ? "下載並開啟：" : mode === "link" ? "開啟影片：" : "查閱：") + material.title;
      const mainClass = icons ? "flex min-h-[132px] w-full min-w-0 flex-1 flex-col items-center justify-start gap-2 rounded-t-[20px] p-3 text-center disabled:opacity-50" : "flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-50";
      const content = <>
        {icons ? <TrainingImageThumbnail key={version.id} version={version} fallback={<FileKindIcon version={version} large />} /> :
          <FileKindIcon version={version} large={false} />}
        <span className="min-w-0 max-w-full space-y-1">
          <span className={"block break-words font-bold " + (icons ? "line-clamp-2 text-sm" : "line-clamp-2 text-[15px]")}>{material.title}</span>
          <span className="block break-words text-xs leading-4 text-[#64645F]">{material.pinned ? "置頂 · " : ""}{trainingFileLabel(version)} · {material.training_date}</span>
          {!icons && <span className="block break-words text-xs leading-4 text-[#64645F]">{normalizeTrainingCategory(material.category)} · v{version.version} · 更新 {new Date(material.updated_at).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei" })}</span>}
        </span>
      </>;
      return <div key={material.id} className={icons ? "flex min-w-0 flex-col rounded-[20px] border border-[#E6EAF0] bg-white shadow-sm" : "flex min-w-0 items-center gap-1 p-2.5"}>
        {link ? <a href={link} target="_blank" rel="noopener noreferrer" aria-label={actionLabel} className={mainClass}>{content}</a> :
          <button type="button" disabled={busy || mode === null} onClick={() => {
            if (mode === "preview" || mode === "download") onOpen(version, mode);
          }} aria-label={actionLabel} className={mainClass}>{content}</button>}
        {(canDownload || showInfo) && <div className={icons ? "flex items-center justify-end gap-1 border-t border-[#E6EAF0] px-2 py-1" : "flex shrink-0 items-center gap-1"}>
          {canDownload && <button type="button" disabled={busy} aria-label={"下載：" + material.title} onClick={() => onOpen(version, "download")} className={buttonClass + " w-11 shrink-0 px-0"}><Download aria-hidden="true" className="h-4 w-4" /></button>}
          {showInfo && <button type="button" disabled={busy} aria-label={"檔案資訊：" + material.title} onClick={() => onInfo(material.id)} className={buttonClass + " w-11 shrink-0 px-0"}><Info aria-hidden="true" className="h-4 w-4" /></button>}
        </div>}
      </div>;
    })}
  </div>;
}
