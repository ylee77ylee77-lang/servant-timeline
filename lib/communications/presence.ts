// Online means a recently confirmed foreground connection, not a logged-in account.
export const PRESENCE_HEARTBEAT_MS = 30_000;
export const PRESENCE_TIMEOUT_MS = 75_000;
export const PRESENCE_POLL_MS = 10_000;
export const PRESENCE_REQUEST_TIMEOUT_MS = 8_000;

export type PeerPresence = Record<string, boolean>;

export function presenceCutoff(now = Date.now()) {
  return new Date(now - PRESENCE_TIMEOUT_MS).toISOString();
}

export function buildPeerPresence(peerIds: string[], onlineIds: string[]): PeerPresence {
  const online = new Set(onlineIds);
  return Object.fromEntries(peerIds.map((id) => [id, online.has(id)]));
}

export function presenceLabel(status: boolean | undefined) {
  if (status === true) return "上線";
  if (status === false) return "未上線";
  return "狀態未確認";
}
