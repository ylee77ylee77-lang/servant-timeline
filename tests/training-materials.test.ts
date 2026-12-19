import test from "node:test";
import assert from "node:assert/strict";
import { MAX_TRAINING_BYTES, trainingFileInfo, trainingLink, sortedTrainingVersions, type TrainingVersion } from "../lib/training/materials.ts";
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
