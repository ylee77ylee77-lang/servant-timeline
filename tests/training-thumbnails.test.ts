import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTrainingImageThumbnail, createTrainingThumbnailQueue, trainingImageThumbnailSource, trainingThumbnailDimensions } from "../lib/training/thumbnails.ts";
import type { TrainingVersion } from "../lib/training/materials.ts";

const imageVersion = {
  id: "version-2", version: 2, storage_path: "qa/photo.png", original_filename: "照片.png",
  mime_type: "image/png", file_size: 1000, external_url: null, created_at: "2026-12-22",
} satisfies TrainingVersion;

test("Only supported private image files are eligible for real thumbnails", () => {
  for (const mime of ["image/png", "image/jpeg", "image/webp", "image/gif"]) {
    assert.deepEqual(trainingImageThumbnailSource({...imageVersion, mime_type:mime}), { path: imageVersion.storage_path, mime });
  }
  for (const version of [
    undefined, {...imageVersion, storage_path:null}, {...imageVersion, external_url:"https://example.com/a.png"},
    {...imageVersion, mime_type:"application/pdf"}, {...imageVersion, mime_type:"image/svg+xml"},
    {...imageVersion, mime_type:"application/vnd.ms-excel"}, {...imageVersion, mime_type:null},
  ]) assert.equal(trainingImageThumbnailSource(version), null);
});

test("Resizing preserves aspect ratio and does not upscale small images", () => {
  assert.deepEqual(trainingThumbnailDimensions(4000, 3000), {width:320,height:240});
  assert.deepEqual(trainingThumbnailDimensions(3000, 4000), {width:240,height:320});
  assert.deepEqual(trainingThumbnailDimensions(80, 40), {width:80,height:40});
  assert.deepEqual(trainingThumbnailDimensions(5000, 1), {width:320,height:1});
  for (const [w,h] of [[0,1],[1,-1],[NaN,2],[1,Infinity]]) assert.equal(trainingThumbnailDimensions(w,h), null);
});

test("Thumbnail queue limits work to two and skips cancelled cards", async () => {
  const queue = createTrainingThumbnailQueue(2);
  const logs: string[] = [];
  const hooks: Array<() => void> = [];
  const done = () => new Promise<void>(resolve => setImmediate(resolve));
  const controllers = Array.from({length:4}, () => new AbortController());
  for (let i=0;i<4;i++) queue(async () => {
    logs.push("start"+i);
    await new Promise<void>(resolve => hooks[i] = resolve);
    logs.push("finish"+i);
  }, controllers[i].signal);
  await done();
  assert.deepEqual(logs,["start0","start1"]);
  controllers[2].abort();
  hooks[0]();
  await done();
  assert.deepEqual(logs,["start0","start1","finish0","start3"]);
  hooks[1](); hooks[3]();
  await done();
  assert.ok(!logs.includes("start2"));
});

test("The canvas thumbnail uses the decoded actual pixels and releases original resources", async t => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const oldWindow = globals.window, oldDocument = globals.document;
  const calls: unknown[][] = [];
  const resized = new Blob(["resized image"], {type:"image/png"});
  class MockImage {
    naturalWidth = 1200;
    naturalHeight = 600;
    onload: (()=>void)|null = null;
    onerror: (()=>void)|null = null;
    set src(_url: string) { queueMicrotask(()=>this.onload?.()); }
    removeAttribute(name: string) { calls.push(["remove",name]); }
  }
  const canvas = {
    width:0, height:0,
    getContext:() => ({drawImage: (...args:unknown[]) => calls.push(args)}),
    toBlob: (cb:(blob:Blob)=>void) => cb(resized),
  };
  globals.window = { Image: MockImage };
  globals.document = { createElement: () => canvas };
  t.mock.method(URL,"createObjectURL",()=> "blob:original");
  const revoke = t.mock.method(URL,"revokeObjectURL",()=>undefined);
  try {
    const thumbnail = await createTrainingImageThumbnail(new Blob(["original"], {type:"image/png"}), "image/png");
    assert.equal(thumbnail, resized);
    assert.ok(calls[0][0] instanceof MockImage);
    assert.deepEqual(calls[0].slice(1), [0,0,320,160]);
    assert.equal(canvas.width,0);
    assert.equal(canvas.height,0);
    assert.deepEqual(revoke.mock.calls[0].arguments,["blob:original"]);
  } finally {
    if (oldWindow === undefined) delete globals.window; else globals.window = oldWindow;
    if (oldDocument === undefined) delete globals.document; else globals.document = oldDocument;
  }
});

test("Real thumbnails are lazy, authenticated, and limited to the grid rather than the details view", () => {
  const library = readFileSync("components/training/TrainingLibrary.tsx","utf8");
  const thumbnail = readFileSync("components/training/TrainingImageThumbnail.tsx","utf8");
  assert.match(library, /mode: "icons", label: "縮圖"/);
  assert.match(library, /const icons = viewMode === "icons"/);
  assert.match(library, /icons \? <TrainingImageThumbnail key=\{version.id\}/);
  assert.match(thumbnail, /new IntersectionObserver/);
  assert.match(thumbnail, /storage\.from\(TRAINING_BUCKET\)\.download\(path\)/);
  assert.match(thumbnail, /controller\.abort\(\)/);
  assert.match(thumbnail, /URL\.revokeObjectURL\(objectUrl\)/);
  assert.match(thumbnail, /object-contain/);
  assert.doesNotMatch(thumbnail,/getPublicUrl|createSignedUrl/);
});
