export const TRAINING_BUCKET = "training-materials";
export const MAX_TRAINING_BYTES = 25 * 1024 * 1024;
export const TRAINING_UNCLASSIFIED = "未分類";
export const TRAINING_CATEGORIES = [
  "總招訓練", "服事流程", "崇拜須知", "聖餐服事", "緊急應變", "參考資料",
] as const;

export function normalizeTrainingCategory(value: string) {
  return value.trim() || TRAINING_UNCLASSIFIED;
}

const RESERVED_FOLDER_NAMES = new Set([TRAINING_UNCLASSIFIED, "全部檔案", "重要資料"]);

export function trainingFolderName(value: string) {
  const name = value.trim();
  if (!name || Array.from(name).length > 60 || RESERVED_FOLDER_NAMES.has(name)) {
    throw new Error("請輸入 1–60 字且不與系統保留名稱重複的資料夾名稱。");
  }
  return name;
}

// The catalog comes from Supabase. Do not reintroduce renamed presets.
export function trainingCategoryOptions(existing?: string, catalog: readonly string[] = TRAINING_CATEGORIES): string[] {
  const options = [...new Set(catalog)].filter(name => name !== TRAINING_UNCLASSIFIED);
  const category = existing?.trim();
  if (category && category !== TRAINING_UNCLASSIFIED && !options.includes(category)) options.push(category);
  return options;
}
export const TRAINING_MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};
export const TRAINING_ACCEPT = Object.keys(TRAINING_MIME_BY_EXTENSION).map(ext => "." + ext).join(",");

export function trainingFileInfo(file: Pick<File,"name"|"size">) {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const mime = Object.hasOwn(TRAINING_MIME_BY_EXTENSION, extension) ? TRAINING_MIME_BY_EXTENSION[extension] : undefined;
  if (!mime || !file.name.includes(".")) throw new Error("不支援此檔案格式。");
  if (!file.size || file.size > MAX_TRAINING_BYTES) throw new Error("檔案須小於或等於 25 MB。");
  const filename = file.name.replace(/[\\/\x00-\x1f\x7f]+/g, "-").slice(0, 200);
  return { extension, mime, filename };
}

export function trainingLink(value: string) {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.href.length > 2000) return null;
    return url.href;
  } catch { return null; }
}

export type TrainingVersion = {
  id: string; version: number; storage_path: string | null;
  original_filename: string | null; mime_type: string | null;
  file_size: number | null; external_url: string | null; created_at: string;
};
export type TrainingMaterial = {
  id: string; title: string; category: string; training_date: string; description: string;
  pinned: boolean; archived: boolean; updated_at: string; training_material_versions: TrainingVersion[];
};
export function sortedTrainingVersions(versions: TrainingVersion[]) {
  return [...versions].sort((a,b) => b.version - a.version);
}
export function trainingFileLabel(version: TrainingVersion) {
  if (version.external_url) return "影片連結";
  return version.original_filename?.split(".").pop()?.toUpperCase() || "檔案";
}
export function trainingMatches(material: TrainingMaterial, query: string, category: string) {
  const q = query.trim().toLowerCase();
  const materialCategory = normalizeTrainingCategory(material.category);
  return (!category || materialCategory === category)
    && (!q || [material.title, materialCategory, material.description, material.training_date,
      ...material.training_material_versions.map(v => v.original_filename ?? "")]
      .some(value => value.toLowerCase().includes(q)));
}

export type TrainingViewMode = "details" | "icons";
export type TrainingSort = "updated" | "date" | "name";
export type TrainingBrowseScope =
  | { kind: "folders" | "all" | "important" }
  | { kind: "category"; category: string };

export function trainingViewPreference(value: string | null): TrainingViewMode {
  return value === "icons" ? "icons" : "details";
}

// Read the role-scoped catalog; unclassified files remain at the library root.
export function trainingFolders(materials: TrainingMaterial[], catalog: readonly string[], includeEmpty: boolean) {
  const counts = new Map<string, number>();
  for (const material of materials) {
    if (material.training_material_versions.length === 0) continue;
    const category = normalizeTrainingCategory(material.category);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return [...new Set(catalog)].filter(category => category !== TRAINING_UNCLASSIFIED)
    .map(category => ({ category, count: counts.get(category) ?? 0 }))
    .filter(folder => includeEmpty || folder.count > 0);
}

export function trainingYears(materials: TrainingMaterial[]) {
  return [...new Set(materials.map(m => m.training_date.slice(0, 4)).filter(y => /^\d{4}$/.test(y)))]
    .sort((a, b) => b.localeCompare(a));
}

export function trainingBrowseMaterials(
  materials: TrainingMaterial[],
  options: { scope: TrainingBrowseScope; query: string; year: string; sort: TrainingSort; archived: boolean }
) {
  const { scope, query, year, sort, archived } = options;
  const category = scope.kind === "category" ? scope.category : "";
  return materials
    .filter(m => m.archived === archived && m.training_material_versions.length > 0
      && (scope.kind !== "important" || m.pinned)
      && (!year || m.training_date.slice(0, 4) === year)
      && trainingMatches(m, query, category))
    .sort((a, b) => {
      const pinned = Number(b.pinned) - Number(a.pinned);
      const byUpdated = Date.parse(b.updated_at) - Date.parse(a.updated_at);
      const byDate = b.training_date.localeCompare(a.training_date);
      const byName = a.title.localeCompare(b.title, "zh-TW");
      return pinned || (sort === "name" ? byName : sort === "date" ? byDate : byUpdated)
        || byUpdated || byDate || byName || a.id.localeCompare(b.id);
    });
}

export function trainingFileKind(version: TrainingVersion | undefined) {
  if (!version) return "other";
  if (version.external_url) return "video";
  const extension = version.original_filename?.split(".").pop()?.toLowerCase();
  if (extension === "pdf" || version.mime_type === "application/pdf") return "pdf";
  if (["xls", "xlsx", "csv"].includes(extension ?? "")) return "spreadsheet";
  if (["doc", "docx"].includes(extension ?? "")) return "document";
  if (["ppt", "pptx"].includes(extension ?? "")) return "presentation";
  if (version.mime_type?.startsWith("image/")) return "image";
  return "other";
}

/** The primary file action is direct; Office files use the device's download/open flow. */
export function trainingFileOpenMode(version: TrainingVersion): "link" | "preview" | "download" | null {
  if (version.external_url) return trainingLink(version.external_url) ? "link" : null;
  if (!version.storage_path) return null;
  return version.mime_type === "application/pdf" || version.mime_type?.startsWith("image/") ? "preview" : "download";
}
