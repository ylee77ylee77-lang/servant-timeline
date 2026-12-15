import { isUuid } from "../services/check-in.ts";
import { parsePushSubscription } from "./background-push.ts";
import { bindingMatchesTarget, parseConfirmedReminderBinding, parseReminderTarget } from "./reminder-binding.ts";

type RpcResult = { data: unknown; error: unknown };
type BindingContext = {
  // Supplied only after requireActiveUser + verified session extraction.
  userId: string;
  sessionId: string;
  roles: readonly string[];
  formalEnabled: boolean;
  adminTestEnabled: boolean;
  rehearsalEnabled: boolean;
  androidEnabled: boolean;
  rpc: (name: string, parameters: Record<string, unknown>) => PromiseLike<RpcResult>;
};
type BindingReply = { status: number; body: Record<string, unknown> };

const unavailable = (): BindingReply => ({ status: 503, body: { error: "尚未確認通知綁定，請重試。" } });
const invalid = (): BindingReply => ({ status: 400, body: { error: "通知綁定資料無效。" } });

function exactKeys(body: Record<string, unknown>, keys: string[]) {
  return Object.keys(body).length === keys.length && Object.keys(body).every(key => keys.includes(key));
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function revision(value: unknown): number | null {
  // PostgREST may serialize bigint as a decimal string. Never lose precision.
  if (typeof value !== "number" && !(typeof value === "string" && /^(0|[1-9]\d*)$/.test(value))) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

/** This boundary is dependency-injected for executable authorization tests.
 * Production callers must authenticate and enforce same-origin before entry.
 * No subscription, key, user ID, session ID or raw database error is returned.
 */
export async function handleVersionedBindingRequest(raw: unknown, context: BindingContext): Promise<BindingReply> {
  const body = record(raw);
  if (!body || (body.action !== "binding-state" && body.action !== "sync-binding")) return invalid();
  const read = body.action === "binding-state";
  if (!exactKeys(body, read ? ["action", "subscription"]
    : ["action", "subscription", "expectedRevision", "intentId", "target"])) return invalid();
  const target = read ? null : parseReminderTarget(body.target);
  if (!read && (!target || typeof body.expectedRevision !== "number" || revision(body.expectedRevision) === null
    || typeof body.intentId !== "string" || body.intentId !== body.intentId.trim() || !isUuid(body.intentId))) return invalid();
  // Reading/revoking an existing Android subscription remains possible when
  // its rollout switch is OFF. Registering still uses the current rollout.
  const sub = parsePushSubscription(body.subscription, read || target?.mode === "none" || context.androidEnabled);
  if (!sub) return invalid();
  if (target?.mode === "admin-test" && !context.roles.includes("admin")) {
    return { status: 403, body: { error: "你沒有管理員權限。" } };
  }
  if (target?.mode === "rehearsal" && !context.roles.some(role => role === "admin" || role === "coordinator")) {
    return { status: 403, body: { error: "你沒有演練通知權限。" } };
  }
  if ((target?.mode === "formal" && !context.formalEnabled)
    || (target?.mode === "admin-test" && !context.adminTestEnabled)
    || (target?.mode === "rehearsal" && !context.rehearsalEnabled)) {
    return { status: 503, body: { error: "此模式的背景通知尚未啟用。" } };
  }

  const parameters: Record<string, unknown> = {
    p_user_id: context.userId, p_session_id: context.sessionId,
    p_endpoint: sub.endpoint, p_p256dh: sub.keys.p256dh, p_auth_secret: sub.keys.auth,
  };
  if (target) Object.assign(parameters, {
    p_expected_revision: body.expectedRevision,
    p_intent_id: (body.intentId as string).toLowerCase(),
    p_mode: target.mode === "none" ? "off" : target.mode,
    p_service_type: target.mode === "formal" || target.mode === "admin-test" ? target.serviceType : null,
    p_expected_check_in_id: target.mode === "formal" ? target.checkInId : null,
    p_rehearsal_id: target.mode === "rehearsal" ? target.rehearsalId : null,
  });

  let result: RpcResult;
  try {
    result = await context.rpc(read ? "get_background_reminder_binding_state" : "sync_background_reminder_binding", parameters);
  } catch { return unavailable(); }
  const row = !result.error && Array.isArray(result.data) && result.data.length === 1 ? record(result.data[0]) : null;
  if (!row) return unavailable();
  if (row.outcome === "denied") return { status: 403, body: { error: "無法確認此裝置的通知權限。", outcome: "denied" } };
  const serverRevision = revision(row.revision);
  if (serverRevision === null || typeof row.enabled !== "boolean"
    || !["bound", "disabled", "blocked", "conflict"].includes(String(row.outcome))) return unavailable();
  const binding = row.enabled ? parseConfirmedReminderBinding({
    mode: row.mode, serviceType: row.service_type, serviceDate: row.service_date,
    checkInId: row.check_in_id, rehearsalId: row.rehearsal_id, expiresAt: row.expires_at,
  }) : null;
  if ((row.enabled && !binding) || (row.outcome === "bound" && !row.enabled)
    || (["disabled", "blocked"].includes(String(row.outcome)) && row.enabled)) return unavailable();
  if (read) return { status: 200, body: { revision: serverRevision, binding } };
  if (row.outcome !== "conflict" && (typeof row.intent_id !== "string" || !isUuid(row.intent_id)
    || row.intent_id.toLowerCase() !== (body.intentId as string).toLowerCase())) return unavailable();
  if (row.outcome === "bound" && (!target || !bindingMatchesTarget(target, binding))) return unavailable();
  if (row.outcome === "disabled" && target?.mode !== "none") return unavailable();
  // An idempotent retry may return the already committed revision. A conflict
  // intentionally returns the current intent so the client cannot mistake it
  // for acknowledgement of the request it just sent.
  return {
    status: row.outcome === "blocked" || row.outcome === "conflict" ? 409 : 200,
    body: { outcome: row.outcome, enabled: row.enabled, revision: serverRevision,
      intentId: typeof row.intent_id === "string" ? row.intent_id : null, binding },
  };
}
