import { NextRequest, NextResponse } from "next/server";
import { communicationErrorResponse, requireCommunicationActor } from "@/lib/communications/access";
import { buildPeerPresence, presenceCutoff } from "@/lib/communications/presence";
import { getSupabaseAdminClient } from "@/lib/supabase/server-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };

function errorResponse(error: unknown) {
  const resolved = communicationErrorResponse(error);
  return NextResponse.json({ error: resolved.message }, { status: resolved.status, headers });
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requireCommunicationActor(request);
    const { error } = await getSupabaseAdminClient()
      .from("communication_presence")
      .upsert({ user_id: actor.userId, last_seen_at: new Date().toISOString() }, { onConflict: "user_id" });
    if (error) throw error;
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function GET(request: NextRequest) {
  try {
    const actor = await requireCommunicationActor(request);
    const supabase = getSupabaseAdminClient();
    // Match the existing communications contact list: admin sees coordinators,
    // coordinator sees admins, and disabled profiles are excluded.
    const targetRole = actor.communicationRole === "admin" ? "coordinator" : "admin";
    const { data: roles, error: roleError } = await supabase
      .from("user_roles").select("user_id").eq("role", targetRole);
    if (roleError) throw roleError;
    const ids = Array.from(new Set((roles ?? []).map((row) => String(row.user_id))))
      .filter((id) => id !== actor.userId);
    if (!ids.length) return NextResponse.json({ presence: {} }, { headers });

    const { data: profiles, error: profileError } = await supabase
      .from("profiles").select("id").in("id", ids).eq("is_active", true);
    if (profileError) throw profileError;
    const peerIds = (profiles ?? []).map((profile) => String(profile.id));
    if (!peerIds.length) return NextResponse.json({ presence: {} }, { headers });

    const { data: rows, error: presenceError } = await supabase
      .from("communication_presence").select("user_id")
      .in("user_id", peerIds).gte("last_seen_at", presenceCutoff());
    if (presenceError) throw presenceError;
    return NextResponse.json({
      presence: buildPeerPresence(peerIds, (rows ?? []).map((row) => String(row.user_id))),
    }, { headers });
  } catch (error) {
    return errorResponse(error);
  }
}
