"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { TRAINING_BUCKET, type TrainingVersion } from "@/lib/training/materials";
import { createTrainingImageThumbnail, queueTrainingThumbnail, trainingImageThumbnailSource } from "@/lib/training/thumbnails";

export default function TrainingImageThumbnail({ version, fallback }: { version: TrainingVersion; fallback: ReactNode }) {
  const source = trainingImageThumbnailSource(version);
  const path = source?.path;
  const mime = source?.mime;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [thumbnail, setThumbnail] = useState<{ path: string; url: string } | null>(null);

  useEffect(() => {
    if (!path || !mime || !containerRef.current) return;
    const controller = new AbortController();
    let objectUrl: string | null = null;
    let started = false;
    let observer: IntersectionObserver | undefined;

    const start = () => {
      if (started) return;
      started = true;
      observer?.disconnect();
      queueTrainingThumbnail(async () => {
        try {
          // The authenticated browser client uses the same private bucket
          // and RLS rules as the existing download/preview actions.
          const { data, error } = await getSupabaseBrowserClient().storage.from(TRAINING_BUCKET).download(path);
          if (error || !data || controller.signal.aborted) return;
          const resized = await createTrainingImageThumbnail(data, mime);
          if (controller.signal.aborted) return;
          objectUrl = URL.createObjectURL(resized);
          setThumbnail({ path, url: objectUrl });
        } catch {
          // Unsupported/corrupt or inaccessible images keep the type icon.
        }
      }, controller.signal);
    };

    if (typeof IntersectionObserver === "function") {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) start();
      }, { rootMargin: "100px" });
      observer.observe(containerRef.current);
    } else start();

    return () => {
      controller.abort();
      observer?.disconnect();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, mime]);

  return <div ref={containerRef} className="flex aspect-[4/3] w-full min-w-0 items-center justify-center overflow-hidden rounded-xl bg-[#F8F7F5]">
    {thumbnail && thumbnail.path === path ? (
      // This is a locally generated, private blob URL, not an image-optimizer input.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={thumbnail.url} alt="" className="h-full w-full object-contain" onError={() => setThumbnail(null)} />
    ) : fallback}
  </div>;
}
