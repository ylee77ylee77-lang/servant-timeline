import { isServiceType } from "../services/catalog.ts";
import { deriveLiveCoordinationScope } from "../services/live-service-status.ts";
import { isLeadServiceOpen, type ServiceActivationState } from "../services/service-activation.ts";

type Service = { id: string; service_date: string; service_type: string; status: string };
type CheckIn = { user_id: string; service_id: string; status: string; checked_in_at: string };
type Assignment = { user_id: string; service_id: string; role_label: string; status: string };

// Mirrors the real check-in route's role-specific operational windows.
// Only existing, published, today's formal check-ins count; no rehearsal,
// administrator test state, page navigation or stale check-in can set this flag.
export function buildServingPeerIds(input: {
  peerIds: string[];
  adminIds: string[];
  activation: ServiceActivationState;
  now: Date;
  services: Service[];
  checkIns: CheckIn[];
  assignments: Assignment[];
}) {
  const { peerIds, adminIds, activation, now, services, checkIns, assignments } = input;
  const peers = new Set(peerIds);
  const admins = new Set(adminIds);
  const validServices = new Map(services.filter((service) =>
    service.service_date === activation.dateKey
    && isServiceType(service.service_type)
    && activation.provisionServiceTypes.includes(service.service_type)
    && ["published", "completed"].includes(service.status)
  ).map((service) => [service.id, service]));
  const labelsByPeer = new Map<string, string[]>();
  for (const row of assignments) {
    if (!peers.has(row.user_id) || !validServices.has(row.service_id)
      || !["scheduled", "confirmed", "completed"].includes(row.status)
      || !["總招", "副總招"].includes(row.role_label)) continue;
    const labels = labelsByPeer.get(row.user_id) ?? [];
    labels.push(row.role_label);
    labelsByPeer.set(row.user_id, labels);
  }
  const serving = new Set<string>();
  for (const checkIn of checkIns) {
    if (!peers.has(checkIn.user_id) || !["checked_in", "station_confirmed"].includes(checkIn.status)) continue;
    const checkedAt = Date.parse(checkIn.checked_in_at);
    if (!Number.isFinite(checkedAt) || checkedAt > now.getTime()) continue;
    const service = validServices.get(checkIn.service_id);
    if (!service || service.status !== "published" || !isServiceType(service.service_type)) continue;
    const isLead = !admins.has(checkIn.user_id) && deriveLiveCoordinationScope({
      isAdmin: false,
      assignmentRoleLabels: labelsByPeer.get(checkIn.user_id) ?? [],
    }) === "all";
    const active = isLead
      ? isLeadServiceOpen(service.service_type, activation)
      : activation.activeServiceTypes.includes(service.service_type);
    if (active) serving.add(checkIn.user_id);
  }
  return [...serving];
}
