export const VOICE_STARTUP_CONFIRMATION = "語音助理已開啟。";

export type VoiceCueKind = "regular" | "return" | "return-retry" | "activation";

/** Scheduled speech can replace a best-effort return cue, but never the
 * explicit OFF -> ON confirmation and its task in the serialized queue. */
export function shouldSupersedeQueuedVoiceCue(kind: VoiceCueKind | null): boolean {
  return kind !== "activation";
}

export function canTestVoiceBeforeCheckIn(roles: readonly string[]) {
  return roles.includes("coordinator") || roles.includes("admin");
}

/** Only a server-verified admin can skip check-in for regular live speech. */
export function canUseRegularVoiceWithoutCheckIn(roles: readonly string[]): boolean {
  return roles.includes("admin");
}


/** Only the exact fixed confirmation, alone or followed by a space and task,
 * can use the preloaded non-task clip. All other speech follows its normal path. */
export function splitVoiceActivation(text: string): string | null {
  const value = text.trim();
  if (value === VOICE_STARTUP_CONFIRMATION) return "";
  return value.startsWith(VOICE_STARTUP_CONFIRMATION + " ")
    ? value.slice(VOICE_STARTUP_CONFIRMATION.length).trim() : null;
}

/** Shared by real and rehearsal service. Load the task in parallel with the
 * fixed greeting; the caller retains its original authorization/cache policy.
 * A cancelled or superseded run never plays a late task response. */
export async function playPreloadedVoiceActivation<T>({
  confirmation, taskText, loadTask, play, isCurrent, taskStillWanted, onConfirmationComplete,
}: {
  confirmation: T;
  taskText: string;
  loadTask: (text: string) => Promise<T | null>;
  play: (clip: T) => Promise<void>;
  isCurrent: () => boolean;
  taskStillWanted: () => boolean;
  onConfirmationComplete: () => void;
}) {
  if (!isCurrent()) return;
  const pending = taskText ? loadTask(taskText).then(
    clip => ({ ok: true as const, clip }), error => ({ ok: false as const, error }),
  ) : null;
  await play(confirmation);
  onConfirmationComplete();
  if (!pending || !isCurrent() || !taskStillWanted()) return;
  const result = await pending;
  if (!isCurrent() || !taskStillWanted()) return;
  if (!result.ok) throw result.error;
  if (!result.clip) throw new Error("語音音檔不存在。");
  await play(result.clip);
}
