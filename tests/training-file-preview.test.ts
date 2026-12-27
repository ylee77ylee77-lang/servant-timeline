import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openTrainingPreviewWindow, closeBlankTrainingPreviewWindow, showTrainingPreviewWindow, retainTrainingPreviewUrl } from "../lib/training/file-preview.ts";

function fakePopup() {
  const calls: string[] = [];
  const popup = {
    opener: { existing: true } as unknown,
    closed: false,
    document: { title:"", body:{textContent:""} },
    location: {
      href: "about:blank",
      replace(url: string) { calls.push(url); this.href = url; },
    },
    close() { this.closed = true; },
  };
  return { popup, handle: popup as unknown as Window, calls };
}

test("Opening a preview creates a blank tab and severs access to the opener before loading", () => {
  const { popup, handle } = fakePopup();
  assert.equal(openTrainingPreviewWindow(() => handle), handle);
  assert.equal(popup.opener, null);
  assert.match(popup.document.body.textContent, /正在讀取檔案/);
  assert.equal(openTrainingPreviewWindow(() => null), null);
  assert.equal(openTrainingPreviewWindow(() => { throw new Error("blocked"); }), null);
});

test("A successful preview navigates the same tab to the original local blob URL", () => {
  const { handle, calls } = fakePopup();
  assert.equal(showTrainingPreviewWindow(handle,"blob:training-document"), "opened");
  assert.deepEqual(calls,["blob:training-document"]);
  assert.equal(showTrainingPreviewWindow(null,"blob:training-document"), "fallback");
});

test("A closed or manually redirected tab is not reopened or overwritten", () => {
  const { popup, handle, calls } = fakePopup();
  popup.closed = true;
  assert.equal(showTrainingPreviewWindow(handle,"blob:preview"), "cancelled");
  popup.closed = false;
  popup.location.href = "https://example.com";
  assert.equal(showTrainingPreviewWindow(handle,"blob:preview"), "cancelled");
  closeBlankTrainingPreviewWindow(handle);
  assert.equal(popup.closed,false);
  assert.deepEqual(calls,[]);
});

test("Failed navigation closes only the unused blank tab and falls back", () => {
  const { popup, handle } = fakePopup();
  popup.location.replace = () => { throw new Error("navigation refused"); };
  assert.equal(showTrainingPreviewWindow(handle,"blob:preview"), "fallback");
  assert.equal(popup.closed,true);
});

test("Blob URLs remain usable until the preview tab closes", t => {
  const { popup, handle } = fakePopup();
  const globalObject = globalThis as unknown as Record<string, unknown>;
  const previousWindow = globalObject.window;
  let tick: () => void = () => undefined;
  let cleared = false;
  globalObject.window = {
    setInterval(cb: () => void) { tick = cb; return 42; },
    clearInterval(id: number) { assert.equal(id,42); cleared = true; },
  };
  const revoke = t.mock.method(URL, "revokeObjectURL", () => undefined);
  try {
    retainTrainingPreviewUrl(handle,"blob:preview");
    tick();
    assert.equal(revoke.mock.callCount(),0);
    popup.closed = true;
    tick();
    assert.deepEqual(revoke.mock.calls[0].arguments,["blob:preview"]);
    assert.equal(cleared,true);
  } finally {
    if (previousWindow === undefined) delete globalObject.window;
    else globalObject.window = previousWindow;
  }
});

test("Preview opens synchronously before authenticated storage fetch; download and in-app fallback remain", () => {
  const library = readFileSync("components/training/TrainingLibrary.tsx","utf8");
  const fn = library.slice(library.indexOf("async function openFile"), library.indexOf("function fileActions"));
  assert.ok(fn.indexOf("openTrainingPreviewWindow()") < fn.indexOf("await getSupabaseBrowserClient()"));
  assert.match(fn,/storage\.from\(TRAINING_BUCKET\)\.download\(version\.storage_path\)/);
  assert.match(fn,/showTrainingPreviewWindow\(popup, url\)/);
  assert.match(fn,/retainTrainingPreviewUrl\(popup, url\)/);
  assert.match(fn,/setPreview\(\{ url, title:/);
  assert.match(fn,/anchor\.download = version\.original_filename/);
  assert.match(fn,/closeBlankTrainingPreviewWindow\(popup\)/);
  assert.doesNotMatch(fn,/getPublicUrl|createSignedUrl/);
});
