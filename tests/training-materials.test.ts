import test from "node:test";
import assert from "node:assert/strict";
import { MAX_TRAINING_BYTES, trainingFileInfo, trainingLink, sortedTrainingVersions, trainingBrowseMaterials, trainingFolders, trainingFolderName, trainingYears, trainingViewPreference, trainingFileKind, trainingFileOpenMode, normalizeTrainingCategory, trainingCategoryOptions, trainingMatches, type TrainingMaterial, type TrainingVersion } from "../lib/training/materials.ts";
test("Excel and standard training files have explicit MIME and support uppercase extensions", () => {
  assert.equal(trainingFileInfo({ name: "總招.XLSX", size: 100 }).mime, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(trainingFileInfo({ name: "總招.xls", size: 100 }).mime, "application/vnd.ms-excel");
  assert.equal(trainingFileInfo({ name: "總招.csv", size: 100 }).mime, "text/csv");
  assert.equal(trainingFileInfo({ name: "手冊.pdf", size: MAX_TRAINING_BYTES }).extension, "pdf");
});
test("Reject invalid file sizes and unsafe or unsupported formats", () => {
  for (const file of [{ name: "a.xlsx", size: 0 }, { name: "a.pdf", size: MAX_TRAINING_BYTES + 1 }, { name: "a.html", size: 1 }, { name: "a.svg", size: 1 }, { name: "a.xlsm", size: 1 }, { name: "pdf", size: 1 }]) {
    assert.throws(() => trainingFileInfo(file));
  }
});
test("Only HTTPS links without credentials", () => {
  assert.equal(trainingLink("https://example.com/lesson"), "https://example.com/lesson");
  for (const url of ["javascript:alert(1)", "http://example.com", "https://a:b@example.com", "file:///abc", "invalid"]) assert.equal(trainingLink(url), null);
});
test("Latest version comes first without changing input", () => {
  const versions = [{version: 1}, {version: 3}, {version: 2}] as TrainingVersion[];
  assert.deepEqual(sortedTrainingVersions(versions).map(v=>v.version), [3,2,1]);
  assert.deepEqual(versions.map(v=>v.version), [1,3,2]);
});


const version = (n: number, filename = "資料.pdf") => ({
  id: String(n), version: n, original_filename: filename, storage_path: "test/" + filename,
  mime_type: "application/pdf", external_url: null, created_at: "2026-12-20", file_size: 12,
} satisfies TrainingVersion);
const doc = (id: string, category: string, date: string, {
  updated = date, pinned = false, archived = false, versions = [version(1)],
} = {}) => ({
  id, title: id, category, training_date: date, pinned, archived, updated_at: updated,
  description: "", training_material_versions: versions,
} satisfies TrainingMaterial);

const browseOptions = {
  scope: { kind: "all" } as const, query: "", year: "", sort: "updated" as const, archived: false,
};

test("Admin sees empty named folders; coordinators see populated folders only; root files have no folder", () => {
  const catalog = ["總招訓練", "服事流程", "崇拜須知", "既有自訂分類", "未分類", "尚未發布"];
  const docs = [
    doc("a", "總招訓練", "2026-12-20"),
    doc("b", " ", "2025-12-20"),
    doc("c", "既有自訂分類", "2026-01-01"),
    doc("d", "總招訓練", "2026-11-20"),
    doc("e", "尚未發布", "2026-12-20", {versions: []}),
  ];
  assert.deepEqual(trainingFolders(docs,catalog,true), [
    {category: "總招訓練", count: 2}, {category: "服事流程", count: 0},
    {category: "崇拜須知", count: 0}, {category: "既有自訂分類", count: 1},
    {category: "尚未發布", count: 0},
  ]);
  assert.deepEqual(trainingFolders(docs,catalog,false), [
    {category: "總招訓練", count: 2}, {category: "既有自訂分類", count: 1},
  ]);
  assert.equal(trainingFolders([],catalog,true).length,5);
  assert.equal(trainingFolders([],catalog,false).length,0);
  assert.equal(docs[1].category," ");
  assert.deepEqual(trainingYears(docs),["2026","2025"]);
  assert.deepEqual(trainingCategoryOptions(undefined,["已重新命名","未分類"]),["已重新命名"]);
  assert.equal(trainingFolderName(" 新資料夾 "),"新資料夾");
  for (const name of [""," ","未分類","全部檔案","重要資料","字".repeat(61)]) assert.throws(()=>trainingFolderName(name));
});

test("File browser excludes archived or unpublished materials and sorts by latest update with pinned first", () => {
  const docs = [
    doc("old", "服事流程", "2026-12-20", {updated: "2026-12-21"}),
    doc("recent-update", "聖餐服事", "2025-01-01", {updated: "2026-12-22"}),
    doc("hidden", "服事流程", "2026-12-23", {archived: true, pinned: true}),
    doc("draft", "參考資料", "2026-12-23", {versions: []}),
    doc("pinned", "參考資料", "2025-01-01", {pinned: true, versions: [version(1), version(3), version(2)]}),
  ];
  assert.deepEqual(trainingBrowseMaterials(docs, browseOptions).map(m => m.id), ["pinned", "recent-update", "old"]);
  assert.deepEqual(trainingBrowseMaterials(docs, {...browseOptions, archived: true}).map(m => m.id), ["hidden"]);
  assert.deepEqual(trainingBrowseMaterials(docs, {...browseOptions, scope: {kind: "important"}}).map(m => m.id), ["pinned"]);
  assert.deepEqual(trainingBrowseMaterials(docs, {...browseOptions, sort: "date"}).map(m => m.id), ["pinned", "old", "recent-update"]);
  assert.deepEqual(docs.map(m => m.id), ["old", "recent-update", "hidden", "draft", "pinned"]);
  assert.equal(sortedTrainingVersions(docs[4].training_material_versions)[0].version, 3);
});

test("Search can cross folders or combine a selected category and year; old version filenames remain searchable", () => {
  const docs = [
    doc("Alpha", "服事流程", "2026-12-01", {versions: [version(1, "歷史檔.xlsx"), version(2, "新版.xlsx")]}),
    doc("Beta", "聖餐服事", "2025-12-01", {versions: [version(1, "歷史檔.xlsx")]}),
    doc("Gamma", "", "2026-01-01"),
  ];
  const cross = trainingBrowseMaterials(docs, {...browseOptions, scope: {kind:"folders"}, query: "歷史檔"});
  assert.deepEqual(cross.map(m => m.id), ["Alpha", "Beta"]);
  assert.deepEqual(trainingBrowseMaterials(docs, {...browseOptions, scope: {kind:"category", category:"服事流程"}, query:"xlsx", year:"2026"}).map(m=>m.id), ["Alpha"]);
  assert.deepEqual(trainingBrowseMaterials(docs, {...browseOptions, scope: {kind:"category", category:"未分類"}}).map(m=>m.id), ["Gamma"]);
  assert.deepEqual(trainingBrowseMaterials(docs, {...browseOptions, year:"2024"}), []);
});

test("File type icons and remembered view are safe with old or unsupported values", () => {
  assert.equal(trainingFileKind(version(1)), "pdf");
  assert.equal(trainingFileKind({...version(1,"表格.XLSX"), mime_type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}), "spreadsheet");
  assert.equal(trainingFileKind({...version(1,"報告.docx"), mime_type:null}), "document");
  assert.equal(trainingFileKind({...version(1,"投影片.pptx"), mime_type:null}), "presentation");
  assert.equal(trainingFileKind({...version(1,"照片.jpg"), mime_type:"image/jpeg"}), "image");
  assert.equal(trainingFileKind({...version(1), external_url:"https://example.com/video"}), "video");
  assert.equal(trainingFileKind(undefined), "other");
  assert.equal(trainingViewPreference("icons"), "icons");
  for (const invalid of [null, "", "detail", "unsupported", "details"]) assert.equal(trainingViewPreference(invalid), "details");
});

test("Optional training categories use the six requested choices and default to unclassified", () => {
  const expected = ["總招訓練", "服事流程", "崇拜須知", "聖餐服事", "緊急應變", "參考資料"];
  assert.deepEqual(trainingCategoryOptions(), expected);
  assert.deepEqual(trainingCategoryOptions("未分類"), expected);
  assert.deepEqual(trainingCategoryOptions("聖餐服事"), expected);
  for (const value of ["", " ", "\t"]) assert.equal(normalizeTrainingCategory(value), "未分類");
  for (const choice of expected) assert.equal(normalizeTrainingCategory(choice), choice);
  assert.deepEqual(trainingCategoryOptions("既有自訂分類"), [...expected, "既有自訂分類"]);
  assert.equal(normalizeTrainingCategory("既有自訂分類"), "既有自訂分類");
  const material = { title: "測試", category: normalizeTrainingCategory(""), description: "", training_date: "2026-12-22", training_material_versions: [] } as unknown as TrainingMaterial;
  assert.equal(trainingMatches(material, "", "未分類"), true);
  assert.equal(trainingMatches(material, "", "總招訓練"), false);
});

test("Primary file actions directly preview PDFs and images, download Office formats and validate video links", () => {
  assert.equal(trainingFileOpenMode(version(1)), "preview");
  assert.equal(trainingFileOpenMode({...version(1,"照片.jpg"), mime_type:"image/jpeg"}), "preview");
  for (const mime_type of ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","application/msword","application/vnd.ms-powerpoint","text/csv",null]) {
    assert.equal(trainingFileOpenMode({...version(1),mime_type}),"download");
  }
  assert.equal(trainingFileOpenMode({...version(1),storage_path:null,external_url:"https://example.com/video"}),"link");
  assert.equal(trainingFileOpenMode({...version(1),storage_path:null,external_url:"javascript:alert(1)"}),null);
  assert.equal(trainingFileOpenMode({...version(1),storage_path:null}),null);
});
