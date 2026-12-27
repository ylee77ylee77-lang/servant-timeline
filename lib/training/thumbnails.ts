import type { TrainingVersion } from "./materials.ts";

const TRAINING_IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const THUMBNAIL_MAX_EDGE = 320;

// Private Storage images only. Never request thumbnails from external links,
// unsupported active content, or records without a stored file.
export function trainingImageThumbnailSource(version: TrainingVersion | undefined) {
  if (!version?.storage_path || version.external_url || !version.mime_type ||
      !TRAINING_IMAGE_MIME_TYPES.has(version.mime_type)) return null;
  return { path: version.storage_path, mime: version.mime_type };
}

export function trainingThumbnailDimensions(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const scale = Math.min(1, THUMBNAIL_MAX_EDGE / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// Keep only two downloads/decodes active to limit memory on mobile devices.
// Unmounted cards are skipped even if they were already queued.
export function createTrainingThumbnailQueue(limit = 2) {
  const pending: Array<{ work: () => Promise<void>; signal: AbortSignal }> = [];
  let active = 0;
  function drain() {
    while (active < limit && pending.length) {
      const next = pending.shift();
      if (!next || next.signal.aborted) continue;
      active += 1;
      void Promise.resolve().then(() => {
        if (!next.signal.aborted) return next.work();
      }).catch(() => undefined).finally(() => { active -= 1; drain(); });
    }
  }
  return (work: () => Promise<void>, signal: AbortSignal) => {
    if (signal.aborted) return;
    pending.push({ work, signal });
    drain();
  };
}

export const queueTrainingThumbnail = createTrainingThumbnailQueue();

export async function createTrainingImageThumbnail(data: Blob, mime: string): Promise<Blob> {
  const source = URL.createObjectURL(new Blob([data], { type: mime }));
  const image = new window.Image();
  let canvas: HTMLCanvasElement | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("無法讀取圖片"));
      image.src = source;
    });
    const dimensions = trainingThumbnailDimensions(image.naturalWidth, image.naturalHeight);
    if (!dimensions) throw new Error("圖片尺寸無效");
    canvas = document.createElement("canvas");
    canvas.width = dimensions.width;
    canvas.height = dimensions.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("無法產生縮圖");
    context.drawImage(image, 0, 0, dimensions.width, dimensions.height);
    const result = await new Promise<Blob | null>(resolve => canvas!.toBlob(resolve, "image/png"));
    if (!result) throw new Error("無法產生縮圖");
    return result;
  } finally {
    image.onload = null;
    image.onerror = null;
    image.removeAttribute("src");
    URL.revokeObjectURL(source);
    if (canvas) { canvas.width = 0; canvas.height = 0; }
  }
}
