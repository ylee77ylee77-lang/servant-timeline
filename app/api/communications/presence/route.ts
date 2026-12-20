import { NextRequest, NextResponse } from "next/server";
import { communicationErrorResponse, requireCommunicationActor } from "@/lib/communications/access";
import { buildPeerPresence, presenceCutoff } from "@/lib/communications/presence";
import { buildServingPeerIds } from "@/lib/communications/serving-presence";
import { getServiceActivationState, isLeadServiceOpen } from "@/lib/services/service-activation";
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

async function readServingPeerIds(
  peerIds: string[],
  targetRole: "coordinator" | "admin",
  now: Date,
) {
  const activation = getServiceActivationState(now);
  const possibleTypes = activation.provisionServiceTypes.filter((type) =>
    activation.activeServiceTypes.includes(type) || isLeadServiceOpen(type, activation)
  );
  if (!possibleTypes.length) return [];
  const supabase = getSupabaseAdminClient();
  // Read only. Do not create schedules, assignments or check-ins from a presence poll.
  const { data: services, error: serviceError } = await supabase
    .from("worship_services").select("id,service_date,service_type,status")
    .eq("service_date", activation.dateKey)
    .in("service_type", activation.provisionServiceTypes)
    .in("status", ["published", "completed"]);
  if (serviceError) throw serviceError;
  const serviceIds = (services ?? []).map((row) => String(row.id));
  const openIds = (services ?? []).filter((row) =>
    row.status === "published" && possibleTypes.some((type) => type === row.service_type)
  ).map((row) => String(row.id));
  if (!openIds.length) return [];

  const { data: checkIns, error: checkInError } = await supabase
    .from("service_check_ins").select("user_id,service_id,status,checked_in_at")
    .in("user_id", peerIds).in("service_id", openIds)
    .in("status", ["checked_in", "station_confirmed"]).lte("checked_in_at", now.toISOString());
  if (checkInError) throw checkInError;
  if (!checkIns?.length) return [];

  // Admins do not use the early lead check-in window, including dual-role users.
  // Only look up assignment/role scope for contacts with a current check-in.
  const checkedPeerIds = Array.from(new Set(checkIns.map((row) => String(row.user_id))));
  const [{ data: admins, error: adminError }, { data: assignments, error: assignmentError }] =
    targetRole === "coordinator" ? await Promise.all([
      supabase.from("user_roles").select("user_id").in("user_id", checkedPeerIds).eq("role", "admin"),
      supabase.from("service_assignments").select("user_id,service_id,role_label,status")
        .in("user_id", checkedPeerIds).in("service_id", serviceIds)
        .in("role_label", ["總招", "副總招"]).in("status", ["scheduled", "confirmed", "completed"]),
    ]) : [{ data: [], error: null }, { data: [], error: null }];
  if (adminError || assignmentError) throw adminError || assignmentError;

  return buildServingPeerIds({
    peerIds,
    adminIds: targetRole === "admin" ? peerIds : (admins ?? []).map((row) => String(row.user_id)),
    activation,
    now,
    services: services ?? [],
    checkIns,
    assignments: assignments ?? [],
  });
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

    const now = new Date();
    const [{ data: rows, error: presenceError }, servingIds] = await Promise.all([
      supabase.from("communication_presence").select("user_id")
        .in("user_id", peerIds).gte("last_seen_at", presenceCutoff(now.getTime())),
      readServingPeerIds(peerIds, targetRole, now),
    ]);
    if (presenceError) throw presenceError;
    return NextResponse.json({
      presence: buildPeerPresence(peerIds, (rows ?? []).map((row) => String(row.user_id)), servingIds),
    }, { headers });
  } catch (error) {
    return errorResponse(error);
  }
}
