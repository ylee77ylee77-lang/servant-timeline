// One attempt plus four delayed retries. The owning effect cancels the cycle
// when its account, consent, or target changes; a stale result cannot publish.
export const REMINDER_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000] as const;

type Timer = ReturnType<typeof setTimeout>;
type Options<T> = {
  run: () => Promise<T>;
  isCurrent: () => boolean;
  onResult: (result: T) => void;
  onError: (error: unknown) => void;
  shouldRetry: (result: T) => boolean;
  schedule?: (task: () => void, delay: number) => Timer;
  cancelScheduled?: (timer: Timer) => void;
};

export function runReminderSyncCycle<T>(options: Options<T>) {
  let cancelled = false;
  let retry = 0;
  let timer: Timer | undefined;
  const schedule = options.schedule ?? setTimeout;
  const cancelScheduled = options.cancelScheduled ?? clearTimeout;
  const current = () => !cancelled && options.isCurrent();

  const attempt = async () => {
    if (!current()) return;
    let retryable = false;
    try {
      const result = await options.run();
      if (!current()) return;
      options.onResult(result);
      retryable = options.shouldRetry(result);
    } catch (error) {
      if (!current()) return;
      options.onError(error);
      retryable = true;
    }
    if (retryable && current() && retry < REMINDER_RETRY_DELAYS_MS.length) {
      timer = schedule(() => { timer = undefined; void attempt(); }, REMINDER_RETRY_DELAYS_MS[retry++]);
    }
  };

  void attempt();
  return () => {
    cancelled = true;
    if (timer !== undefined) cancelScheduled(timer);
  };
}
