export const TRAINING_BUCKET = "training-materials";
export const MAX_TRAINING_BYTES = 25 * 1024 * 1024;
export const TRAINING_UNCLASSIFIED = "未分類";
export const TRAINING_CATEGORIES = [
  "總招訓練", "服事流程", "崇拜須知", "聖餐服事", "緊急應變", "參考資料",
] as const;

export function normalizeTrainingCategory(value: string) {
  return value.trim() || TRAINING_UNCLASSIFIED;
}

// Existing custom categories can still be retained when editing a published item.
export function trainingCategoryOptions(existing?: string): string[] {
  const options: string[] = [...TRAINING_CATEGORIES];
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
  return (!category || material.category === category)
    && (!q || [material.title, material.category, material.description, material.training_date,
      ...material.training_material_versions.map(v => v.original_filename ?? "")]
      .some(value => value.toLowerCase().includes(q)));
}

// A compact check-in summary uses the same current-version and publication rules
// as the full library, independent of the user's search/archive filters.
export function recentTrainingMaterials(materials: TrainingMaterial[]) {
  return materials
    .filter(material => !material.archived)
    .flatMap(material => {
      const version = sortedTrainingVersions(material.training_material_versions)[0];
      return version ? [{ material, version }] : [];
    })
    .sort((a, b) => Number(b.material.pinned) - Number(a.material.pinned)
      || b.material.training_date.localeCompare(a.material.training_date)
      || b.material.updated_at.localeCompare(a.material.updated_at)
      || a.material.id.localeCompare(b.material.id))
    .slice(0, 2);
}
