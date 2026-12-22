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
  assert.equal(result.publicBody, "這是＊＊的安排,請聯絡 ＊＊");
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
