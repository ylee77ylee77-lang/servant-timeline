// Online means a recently confirmed foreground connection, not a logged-in account.
export const PRESENCE_HEARTBEAT_MS = 30_000;
export const PRESENCE_TIMEOUT_MS = 75_000;
export const PRESENCE_POLL_MS = 10_000;
export const PRESENCE_REQUEST_TIMEOUT_MS = 8_000;

export type PresenceStatus = "serving" | "online" | "offline";
export type PeerPresence = Record<string, PresenceStatus>;

export function presenceCutoff(now = Date.now()) {
  return new Date(now - PRESENCE_TIMEOUT_MS).toISOString();
}

export function buildPeerPresence(peerIds: string[], onlineIds: string[], servingIds: string[]): PeerPresence {
  const online = new Set(onlineIds);
  const serving = new Set(servingIds);
  // One indicator per contact. A verified current service takes precedence
  // regardless of whether its participant has the app in the foreground.
  return Object.fromEntries(peerIds.map((id): [string, PresenceStatus] =>
    [id, serving.has(id) ? "serving" : online.has(id) ? "online" : "offline"]
  ));
}

export function presenceLabel(status: PresenceStatus | undefined) {
  if (status === "serving") return "服事中";
  if (status === "online") return "上線";
  if (status === "offline") return "未上線";
  return "狀態未確認";
}
