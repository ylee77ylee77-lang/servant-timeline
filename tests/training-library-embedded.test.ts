import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Report page embeds the training library only for authorized leaders after check-in controls", () => {
  const app = readFileSync("app/page.tsx", "utf8");
  const start = app.indexOf("const renderCheckinView = () =>");
  const end = app.indexOf("const renderStationView = () =>", start);
  const checkin = app.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(checkin, /\{isCoordinator && <TrainingLibrary key=\{session\.user\.id\} embedded announcementCard=\{isAdmin \? <ServiceAnnouncementCard board=\{announcementBoard\} \/> : undefined\} \/>\}/);
  assert.ok(checkin.indexOf("進入今日共用流程") < checkin.indexOf("<TrainingLibrary"));
  assert.doesNotMatch(checkin, /href=["']\/training["']/);
  assert.match(checkin, /onClick=\{openCheckedInTimeline\}/);
  assert.match(checkin, /onClick=\{rehearsal\.enter\}/);
});

test("Check-in stays compact and opens the file library in-place using a modal instead of a new route", () => {
  const component = readFileSync("components/training/TrainingLibrary.tsx", "utf8");
  const route = readFileSync("app/training/page.tsx", "utf8");
  assert.match(component, /if \(!isCoordinator\) return embedded \? null/);
  assert.match(component, /grid grid-cols-2 items-stretch/);
  assert.match(component, /aria-haspopup="dialog" aria-expanded=\{expanded\}/);
  assert.match(component, /dialog\.showModal\(\)/);
  assert.match(component, /<dialog ref=\{dialogRef\}/);
  assert.match(component, /\{expanded && <><div inert=\{!!preview\}>\{libraryContent\}/);
  assert.doesNotMatch(component, /返回報到|訓練資料庫|訓練資料/);
  assert.match(component, /資料庫<ChevronRight/);
  assert.match(component, /onClick=\{goBack\}/);
  assert.match(component, /else if \(selected\) returnToList\(\)/);
  assert.match(component, /else if \(!showFolders\) openScope/);
  assert.match(component, /announcementCard \? "grid grid-cols-2 items-stretch gap-2\.5" : "grid grid-cols-1"/);
  assert.doesNotMatch(component, /recentTrainingMaterials|展開全部/);
  assert.match(component, /\{announcementCard\}/);
  assert.doesNotMatch(component, /尚未啟用/);
  assert.match(route, /<TrainingLibrary \/>/);
});

test("Folder browser has a persistent detail/icon switch, search and year filters; archive and file actions stay gated", () => {
  const component = readFileSync("components/training/TrainingLibrary.tsx", "utf8");
  assert.match(component, /useState<TrainingViewMode>\("details"\)/);
  assert.match(component, /session\.user\.id/);
  assert.match(component, /localStorage\.getItem\(viewKey\)/);
  assert.match(component, /localStorage\.setItem\(viewKey, mode\)/);
  assert.match(component, /trainingFolders\(applicable, folderNames, isAdmin\)/);
  assert.match(component, /分類資料夾/);
  assert.match(component, /min-h-14 w-full min-w-0 items-center gap-3/);
  assert.match(component, /label: "清單"/);
  assert.match(component, /trainingBrowseMaterials\(materials, \{ scope, query, year, sort, archived: showArchived \}\)/);
  assert.match(component, /aria-pressed=\{viewMode === mode\}/);
  assert.match(component, /aria-label="依年份篩選"/);
  assert.match(component, /aria-label="檔案排序"/);
  assert.match(component, /openFile\(version, "download"\)/);
  assert.match(component, /if \(!isAdmin \|\| busy\) return/);
  assert.match(component, /\{isAdmin && <div className="flex flex-wrap gap-2 border-t/);
  assert.match(component, /required=\{!file\} accept=\{TRAINING_ACCEPT\}/);
  assert.match(component, /版本 \{latest\.version\}（最新版）/);
});

test("Publish and edit both use the optional native category dropdown and normalized category", () => {
  const component = readFileSync("components/training/TrainingLibrary.tsx", "utf8");
  assert.match(component, /分類（選填）\s*<select className=\{inputClass\} value=\{form\.category\}/);
  assert.match(component, /<option value="">\{TRAINING_UNCLASSIFIED\}<\/option>/);
  assert.match(component, /trainingCategoryOptions\(materials\.find\(m => m\.id === editing\)\?\.category, folderNames\)/);
  assert.doesNotMatch(component, /<select[^>]*required[^>]*value=\{form\.category\}/);
  assert.match(component, /categoryValue = normalizeTrainingCategory\(form\.category\)/);
  assert.match(component, /if \(!title \|\| !form\.trainingDate\)/);
  assert.match(component, /\.update\(\{ title, category: categoryValue,/);
  assert.match(component, /p_category: categoryValue,/);
});

test("Folder administration is admin-only, root files remain reachable, and virtual folders are absent", () => {
  const component = readFileSync("components/training/TrainingLibrary.tsx", "utf8");
  assert.match(component, /db\.from\("training_folders"\)\.select\("name"\)/);
  assert.match(component, /if \(!isAdmin \|\| !folderEditor \|\| busy/);
  assert.match(component, /新增資料夾/);
  assert.match(component, /重新命名資料夾/);
  assert.match(component, /<TrainingMaterialList items=\{rootFiles\}/);
  assert.doesNotMatch(component, /全部檔案|重要資料/);
});

test("File rows directly open the newest file or link and download in both views; info is a separate optional action", () => {
  const component = readFileSync("components/training/TrainingLibrary.tsx", "utf8");
  const list = component.slice(component.indexOf("function TrainingMaterialList("));
  assert.match(list, /sortedTrainingVersions\(material\.training_material_versions\)\[0\]/);
  assert.match(list, /trainingFileOpenMode\(version\)/);
  assert.match(list, /href=\{link\} target="_blank" rel="noopener noreferrer"/);
  assert.match(list, /if \(mode === "preview" \|\| mode === "download"\) onOpen\(version, mode\)/);
  assert.match(list, /aria-label=\{"下載：" \+ material\.title\} onClick=\{\(\) => onOpen\(version, "download"\)\}/);
  assert.match(list, /const showInfo = isAdmin \|\| material\.training_material_versions\.length > 1 \|\| !!material\.description/);
  assert.match(list, /aria-label=\{"檔案資訊：" \+ material\.title\} onClick=\{\(\) => onInfo\(material\.id\)\}/);
  assert.doesNotMatch(list, /onSelect\(material\.id\)/);
  assert.doesNotMatch(component, /fileActions\(latest\)/);
  assert.match(component, /onOpen=\{\(version, mode\) => void openFile\(version, mode\)\}/);
});
