import assert from "node:assert/strict";
import test from "node:test";
import { moderateMessage, validMessageBody } from "../lib/message-board/moderation.ts";

test("keeps encouragement, reasonable criticism, scripture and neutral discussions", () => {
  for (const body of ["謝謝大家服事辛苦了！", "我不同意這個流程，建議把說明改清楚。", "不可殺人。", "請協助預防性騷擾。", "耶穌為我們死而復活。"]) {
    assert.deepEqual(moderateMessage(body), { publicBody: body, visibility: "visible", reasons: [] });
  }
});
test("masks profanity and contact information without publishing original", () => {
  const result = moderateMessage("這是白癡的安排，請聯絡 0912-345-678");
  assert.equal(result.visibility, "masked");
  assert.equal(result.publicBody, "這是#@!%的安排,請聯絡 ＊＊");
  assert.equal(moderateMessage("name@example.com").publicBody, "＊＊");
});
test("hides direct threats, degrading attacks, sexual solicitation and evasions", () => {
  for (const body of ["我要殺了你", "你是廢物", "約炮", "fuck you", "你 去 死", "幹\u200b 你 娘", "白 癡 0912345678"]) {
    const result = moderateMessage(body);
    assert.equal(result.visibility, "hidden", body);
    assert.equal(result.publicBody, "");
  }
});
test("keeps privacy flags when other severe categories also match", () => {
  const result = moderateMessage("你去死 0912345678");
  assert.equal(result.visibility, "hidden");
  assert.ok(result.reasons.includes("個人聯絡資訊"));
});
test("validates size and rejects empty and NUL text", () => {
  assert.ok(validMessageBody("😀".repeat(500)));
  for (const invalid of ["", "  ", "a".repeat(501), "a\u0000", 42]) assert.equal(validMessageBody(invalid), false);
});

test("masks direct humiliation without requiring a profanity match", () => {
  for (const body of ["你到底有沒有腦袋？", "你怎麼這麼笨", "你根本不配服事", "你給我閉嘴", "你是笨蛋", "你真的沒用"]) {
    const result = moderateMessage(body);
    assert.equal(result.visibility, "masked", body);
    assert.ok(result.publicBody.includes("#@!%"), body);
    assert.ok(result.reasons.includes("不禮貌或貶抑用語"), body);
    assert.ok(!result.publicBody.includes("笨蛋"));
  }
  assert.equal(moderateMessage("這次流程有問題，你根本不配服事。").publicBody, "這次流程有問題,#@!%。");
});
test("does not indiscriminately mask normal criticism, suggestions or ordinary words", () => {
  for (const body of ["這次服事安排不合理，我希望調整。", "你沒用新的流程嗎？", "你沒用 新的流程嗎？", "你真的沒用過這個工具嗎？", "這個做法沒用，我建議換個方式。", "我認為你剛才的處理方式不妥。", "我們需要再討論總招資格與服事安排。", "他沒有遵守規定。"]) {
    assert.deepEqual(moderateMessage(body), { publicBody: body, visibility: "visible", reasons: [] });
  }
});
