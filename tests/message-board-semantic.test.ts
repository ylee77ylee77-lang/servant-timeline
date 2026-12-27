import assert from "node:assert/strict";
import test from "node:test";
import { analyzeSemantic, applySemanticDecision, semanticConfig } from "../lib/message-board/semantic-moderation.ts";

const config = { accountId: "a".repeat(32), token: "fake-test-token" };
const ok = (decision: unknown, finish_reason = "stop") =>
  new Response(JSON.stringify({ choices: [{ finish_reason, message: { content: JSON.stringify(decision) } }] }), { status: 200 });

test("free-only config defaults off, requires a verified opt-in and fixed account", () => {
  assert.equal(semanticConfig({}), null);
  assert.equal(semanticConfig({ BOARD_AI_FREE_ONLY: "true" }), null);
  assert.equal(semanticConfig({ BOARD_AI_FREE_ONLY: "false", BOARD_AI_CLOUDFLARE_ACCOUNT_ID: config.accountId, BOARD_AI_CLOUDFLARE_TOKEN: config.token }), null);
  assert.deepEqual(semanticConfig({ BOARD_AI_FREE_ONLY: "true", BOARD_AI_CLOUDFLARE_ACCOUNT_ID: config.accountId, BOARD_AI_CLOUDFLARE_TOKEN: config.token }), { ...config, moderationKey: undefined });
});
test("preserves normal criticism and scripture exactly; only masks exact spans", () => {
  for (const original of ["我不同意今天的安排，希望改善。", "不可殺人。", "今天很辛苦，流程有點混亂。"]) {
    assert.deepEqual(applySemanticDecision(original, { decision: "allow", spans: [] }), { publicBody: original, visibility: "visible", reasons: [] });
  }
  const result = applySemanticDecision("今天流程需要改善。你真有才，這麼簡單都能搞砸。", { decision: "mask", spans: ["你真有才，這麼簡單都能搞砸"] });
  assert.equal(result.publicBody, "今天流程需要改善。#@!%。");
  assert.equal(result.visibility, "masked");
});
test("review or privacy hides original; malformed output cannot publish or rewrite", () => {
  for (const value of [
    { decision: "review", spans: [] }, { decision: "privacy", spans: [] },
    { decision: "allow", spans: ["文字"] }, { decision: "mask", spans: ["杜撰"] },
    { decision: "mask", spans: ["文字", "文字"] }, { decision: "allow" },
    { decision: "allow", spans: [], publicBody: "injected text" }, // no model rewrite field is used
  ]) {
    const result = applySemanticDecision("文字", value);
    if ("publicBody" in value) assert.equal(result.publicBody, "文字");
    else assert.equal(result.publicBody, "");
  }
  assert.ok(applySemanticDecision("文字", { decision: "privacy", spans: [] }).reasons.includes("個人聯絡資訊"));
});
test("Cloudflare uses only fixed direct model, one bounded call and no author identifiers", async () => {
  let calls = 0;
  const result = await analyzeSemantic("這個安排不合理", config, async (url, init) => {
    calls++;
    assert.equal(url, "https://api.cloudflare.com/client/v4/accounts/" + config.accountId + "/ai/v1/chat/completions");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "@cf/google/gemma-4-26b-a4b-it");
    assert.equal(body.max_tokens, 256);
    assert.deepEqual(JSON.parse(body.messages[1].content), { comment: "這個安排不合理" });
    assert.equal(init?.redirect, "error");
    return ok({ decision: "allow", spans: [] });
  });
  assert.equal(calls, 1);
  assert.equal(result.visibility, "visible");
});
test("provider limits, errors and incomplete output fail closed without retries", async () => {
  for (const reply of [() => new Response("", { status: 429 }), () => new Response("", { status: 403 }), () => ok({ decision: "allow", spans: [] }, "length"), () => { throw new Error("network error"); }]) {
    let calls = 0;
    const result = await analyzeSemantic("測試", config, async () => { calls++; return reply(); });
    assert.equal(result.visibility, "hidden");
    assert.equal(result.publicBody, "");
    assert.equal(calls, 1);
  }
});
test("optional free moderation never uses a paid generation endpoint", async () => {
  let calls = 0;
  const result = await analyzeSemantic("測試", { ...config, moderationKey: "fake-test-key" }, async (url, init) => {
    calls++;
    assert.equal(url, "https://api.openai.com/v1/moderations");
    assert.equal(JSON.parse(String(init?.body)).model, "omni-moderation-latest");
    return new Response(JSON.stringify({ results: [{ flagged: true }] }), { status: 200 });
  });
  assert.equal(calls, 1);
  assert.equal(result.visibility, "hidden");
});
