import test from "node:test";
import assert from "node:assert/strict";
import { runReminderSyncCycle } from "../lib/notifications/reminder-sync-cycle.ts";

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
function clock() {
  const pending = new Map<number, () => void>();
  const delays: number[] = [];
  let id = 0;
  return {
    pending, delays,
    schedule: (task: () => void, delay: number) => {
      delays.push(delay);
      pending.set(++id, task);
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    cancelScheduled: (timer: ReturnType<typeof setTimeout>) => { pending.delete(timer as unknown as number); },
    next: async () => {
      const item = pending.entries().next().value;
      assert.ok(item, "a retry must be scheduled");
      pending.delete(item[0]);
      item[1]();
      await flush();
    },
  };
}

test("temporary iPhone configuration failures recover with the same preparation attempt", async () => {
  const timer = clock();
  let attempts = 0;
  let prepared = 0;
  const results: string[] = [];
  runReminderSyncCycle({
    ...timer, isCurrent: () => true,
    run: async () => {
      if (++attempts < 3) throw new Error("configuration unavailable");
      prepared++;
      return "bound";
    },
    onResult: value => { results.push(value); }, onError: () => {}, shouldRetry: () => false,
  });
  await flush();
  await timer.next();
  await timer.next();
  assert.equal(attempts, 3);
  assert.equal(prepared, 1);
  assert.deepEqual(results, ["bound"]);
  assert.deepEqual(timer.delays, [1_000, 2_000]);
  assert.equal(timer.pending.size, 0);
});

test("persistent registration failure stops after one attempt and four retries", async () => {
  const timer = clock();
  let attempts = 0;
  runReminderSyncCycle({
    ...timer, isCurrent: () => true,
    run: async () => { attempts++; return { retryable: true }; },
    onResult: () => {}, onError: () => {}, shouldRetry: value => value.retryable,
  });
  await flush();
  for (let i = 0; i < 4; i++) await timer.next();
  assert.equal(attempts, 5);
  assert.deepEqual(timer.delays, [1_000, 2_000, 4_000, 8_000]);
  assert.equal(timer.pending.size, 0);
});

test("OFF or account/target change cancels pending retries", async () => {
  const timer = clock();
  let attempts = 0;
  const stop = runReminderSyncCycle({
    ...timer, isCurrent: () => true,
    run: async () => { attempts++; throw new Error("offline"); },
    onResult: () => {}, onError: () => {}, shouldRetry: () => false,
  });
  await flush();
  assert.equal(timer.pending.size, 1);
  stop();
  assert.equal(timer.pending.size, 0);
  assert.equal(attempts, 1);
});

test("late old-service response cannot overwrite the new target's acknowledgement", async () => {
  const timer = clock();
  let resolve!: (value: string) => void;
  let current = true;
  const results: string[] = [];
  runReminderSyncCycle({
    ...timer, isCurrent: () => current,
    run: () => new Promise<string>(done => { resolve = done; }),
    onResult: value => { results.push(value); }, onError: () => { results.push("error"); },
    shouldRetry: () => true,
  });
  current = false;
  resolve("主一堂");
  await flush();
  assert.deepEqual(results, []);
  assert.equal(timer.pending.size, 0);
});

test("permission and eligibility denials are not silently retried", async () => {
  const timer = clock();
  const results: string[] = [];
  runReminderSyncCycle({
    ...timer, isCurrent: () => true,
    run: async () => ({ message: "請確認正式報到", retryable: false }),
    onResult: value => { results.push(value.message); }, onError: () => {},
    shouldRetry: value => value.retryable,
  });
  await flush();
  assert.deepEqual(results, ["請確認正式報到"]);
  assert.equal(timer.pending.size, 0);
});
