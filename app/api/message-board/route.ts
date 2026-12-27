import { NextRequest, NextResponse } from "next/server";
import { requireActiveUser, getAuthErrorResponse } from "@/lib/auth/require-admin";
import { getSupabaseAdminClient } from "@/lib/supabase/server-admin";
import { moderateMessage, validMessageBody, type Visibility } from "@/lib/message-board/moderation";
import { analyzeSemantic, semanticConfig, unavailableReview } from "@/lib/message-board/semantic-moderation";
import { BOARD_MAX_PAGE_SIZE, BOARD_PAGE_SIZE } from "@/lib/message-board/feed-refresh";

const headers = { "Cache-Control": "private, no-store, max-age=0" };
const response = (value: unknown, status = 200) => NextResponse.json(value, { status, headers });
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const invalid = () => response({ error: "請確認留言或操作內容。" }, 400);
const actions = ["create", "edit", "delete", "like", "report", "approve", "hide"];
function dbError(message: string) {
  const errors: Record<string, [number, string]> = {
    board_forbidden: [403, "你沒有此操作權限。"],
    board_missing: [404, "此留言已無法查閱。"],
    board_invalid: [400, "請確認操作內容。"],
    board_rate_limit: [429, "操作太頻繁，請稍後再試。"],
    board_conflict: [409, "留言已更新，請重新整理後再試。"],
    board_privacy: [400, "涉及個人資訊，請保留屏蔽或請作者修改。"],
  };
  const [status, error] = errors[message] ?? [500, "暫時無法讀取留言板，請稍後再試。"];
  return response({ error }, status);
}
function authError(error: unknown) {
  const { status, message } = getAuthErrorResponse(error);
  return response({ error: message }, status);
}

export async function GET(request: NextRequest) {
  try {
    const user = await requireActiveUser(request);
    const params = request.nextUrl.searchParams;
    const review = params.get("mode") === "review";
    const summary = params.get("summary") === "1";
    const parent = params.get("thread");
    const offset = Number(params.get("offset") ?? "0");
    const requestedLimit = Number(params.get("limit") ?? BOARD_PAGE_SIZE);
    if ((parent !== null && !uuid(parent)) || !Number.isSafeInteger(offset) || offset < 0 || offset > 10000 || !Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > BOARD_MAX_PAGE_SIZE || (summary && (parent || review))) return invalid();
    if (review && !user.roles.includes("admin")) return dbError("board_forbidden");
    const limit = summary ? 1 : requestedLimit;
    const db = getSupabaseAdminClient();
    const { data, error } = review
      ? await db.rpc("board_review_queue", { p_actor: user.userId, p_offset: offset, p_limit: limit + 1 })
      : await db.rpc("board_feed", { p_actor: user.userId, p_parent: parent, p_offset: summary ? 0 : offset, p_limit: summary ? 1 : limit + 1, p_public_only: summary });
    if (error) return dbError(error.message);
    const rows = Array.isArray(data) ? data : [];
    // The RPC enforces thread scope. Refresh the header too, selecting only
    // the published text for other viewers; raw text is queried only by owner.
    let threadHeader: { body: string; visibility: Visibility } | undefined;
    if (parent && !review && !summary) {
      const { data: root, error: rootError } = await db.from("board_posts")
        .select("author_id,public_body,visibility").eq("id", parent)
        .is("parent_id", null).is("deleted_at", null).maybeSingle();
      if (rootError) return dbError(rootError.message);
      if (!root || (root.visibility === "hidden" && root.author_id !== user.userId)) return dbError("board_missing");
      if (root.author_id === user.userId) {
        const { data: ownRoot, error: ownError } = await db.from("board_posts")
          .select("original_body,visibility").eq("id", parent).eq("author_id", user.userId)
          .is("parent_id", null).is("deleted_at", null).maybeSingle();
        if (ownError) return dbError(ownError.message);
        if (!ownRoot) return dbError("board_missing");
        threadHeader = { body: ownRoot.original_body, visibility: ownRoot.visibility as Visibility };
      } else {
        threadHeader = { body: root.public_body, visibility: "visible" };
      }
    }
    return response({ items: rows.slice(0, limit), more: rows.length > limit, ...(threadHeader ? { threadHeader } : {}) });
  } catch (error) {
    return authError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireActiveUser(request);
    if (Number(request.headers.get("content-length") ?? 0) > 12000) return invalid();
    const raw = await request.text();
    if (raw.length > 12000) return invalid();
    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return invalid();
      payload = parsed as Record<string, unknown>;
    } catch { return invalid(); }
    const { action, id, parentId, body, liked, reason, expected } = payload;
    if (typeof action !== "string" || !actions.includes(action)) return invalid();
    if (action !== "create" && !uuid(id)) return invalid();
    if (parentId != null && (!uuid(parentId) || action !== "create")) return invalid();
    if (["approve", "hide"].includes(action) && !user.roles.includes("admin")) return dbError("board_forbidden");
    if (["edit", "approve", "hide"].includes(action) && (typeof expected !== "string" || expected.length > 64 || !Number.isFinite(Date.parse(expected)))) return invalid();
    if (action === "like" && typeof liked !== "boolean") return invalid();
    if (action === "report" && !["inappropriate", "privacy", "harassment", "other"].includes(String(reason))) return invalid();
    const db = getSupabaseAdminClient();
    let original: string | null = null;
    let moderated = null;
    if (action === "create" || action === "edit") {
      if (!validMessageBody(body)) return invalid();
      original = body;
      moderated = moderateMessage(body);
      const config = semanticConfig(process.env);
      // Local matches are already private/masked and queued for review. Never
      // send those originals to an external provider.
      if (config && moderated.visibility === "visible") {
        const { data: gate, error: gateError } = await db.rpc("board_reserve_ai", {
          p_actor: user.userId, p_action: action, p_post: uuid(id) ? id : null,
          p_parent: uuid(parentId) ? parentId : null, p_text: body, p_expected: typeof expected === "string" ? expected : null,
        });
        if (gateError) return dbError(gateError.message);
        if (gate === "unchanged") return response({ ok: true });
        moderated = gate === "reserved"
          ? await analyzeSemantic(body, config)
          : gate === "private"
            ? { publicBody: "", visibility: "hidden", reasons: ["AI 審核：可能含姓名，等待管理員確認"] }
            : unavailableReview();
      }
    }
    const { error } = await db.rpc("board_mutate", {
      p_actor: user.userId, p_action: action, p_post: uuid(id) ? id : null, p_parent: uuid(parentId) ? parentId : null,
      p_original: original, p_display: moderated?.publicBody ?? null, p_visibility: moderated?.visibility ?? null,
      p_reasons: moderated?.reasons ?? [], p_liked: typeof liked === "boolean" ? liked : null,
      p_reason: typeof reason === "string" ? reason : null, p_expected: typeof expected === "string" ? expected : null,
    });
    if (error) return dbError(error.message);
    return response({ ok: true });
  } catch (error) {
    return authError(error);
  }
}
