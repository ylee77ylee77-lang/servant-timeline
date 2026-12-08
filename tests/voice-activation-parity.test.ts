import assert from "node:assert/strict";
import test from "node:test";
import { playPreloadedVoiceActivation, splitVoiceActivation, VOICE_STARTUP_CONFIRMATION, shouldSupersedeQueuedVoiceCue } from "../lib/voice/startup-confirmation.ts";

test("only the exact fixed greeting may use the cached activation clip", () => {
  assert.equal(splitVoiceActivation(VOICE_STARTUP_CONFIRMATION), "");
  assert.equal(splitVoiceActivation(VOICE_STARTUP_CONFIRMATION + " 下一個任務。"), "下一個任務。");
  assert.equal(splitVoiceActivation("目前任務。"), null);
  assert.equal(splitVoiceActivation(VOICE_STARTUP_CONFIRMATION + "非預期連接"), null);
});

for (const mode of ["formal", "rehearsal"]) {
  test(mode + ": confirmation plays immediately while task authorization is pending, then plays the task once", async () => {
    let resolveTask!: (clip: string) => void;
    let completeIntro!: () => void;
    const log: string[] = [];
    const run = playPreloadedVoiceActivation({
      confirmation: "intro", taskText: "task",
      loadTask: async text => { log.push("load:" + text); return new Promise<string>(resolve => { resolveTask = resolve; }); },
      play: async clip => { log.push("play:" + clip); if (clip === "intro") await new Promise<void>(resolve => { completeIntro = resolve; }); },
      isCurrent: () => true, taskStillWanted: () => true, onConfirmationComplete: () => { log.push("intro done"); },
    });
    assert.deepEqual(log, ["load:task", "play:intro"]);
    resolveTask("task clip");
    await Promise.resolve();
    assert.deepEqual(log, ["load:task", "play:intro"]);
    completeIntro();
    await run;
    assert.deepEqual(log, ["load:task", "play:intro", "intro done", "play:task clip"]);
  });
}
test("ending service or disabling voice while task audio is pending suppresses late playback", async () => {
  let active = true;
  let resolveTask!: (clip: string) => void;
  const played: string[] = [];
  const run = playPreloadedVoiceActivation({
    confirmation: "intro", taskText: "task",
    loadTask: async () => new Promise<string>(resolve => { resolveTask = resolve; }),
    play: async clip => { played.push(clip); },
    isCurrent: () => active, taskStillWanted: () => true, onConfirmationComplete: () => {},
  });
  active = false;
  resolveTask("late");
  await run;
  assert.deepEqual(played, ["intro"]);
});
test("scheduled reminder supersedes task cue, denial never plays task, empty task never fetches", async () => {
  const played: string[] = [];
  let wanted = true;
  const base = { confirmation: "intro", taskText: "task", play: async (clip: string) => { played.push(clip); wanted = false; }, isCurrent: () => true, taskStillWanted: () => wanted, onConfirmationComplete: () => {} };
  await playPreloadedVoiceActivation({ ...base, loadTask: async () => { throw Error("denied"); } });
  assert.deepEqual(played, ["intro"]);
  await assert.rejects(playPreloadedVoiceActivation({ ...base, taskStillWanted: () => true, loadTask: async () => { throw Error("denied"); } }), /denied/);
  await playPreloadedVoiceActivation({ ...base, taskText: "", loadTask: async () => { throw Error("must not load"); } });
  assert.deepEqual(played, ["intro", "intro", "intro"]);
});

for (const mode of ["formal", "rehearsal"]) {
  test(mode + ": an imminent scheduled reminder cannot remove an explicit activation task", async () => {
    const played: string[] = [];
    let wanted = true;
    let finishIntro!: () => void;
    let resolveTask!: (clip: string) => void;
    const run = playPreloadedVoiceActivation({
      confirmation: "intro", taskText: "task",
      loadTask: async () => new Promise<string>(resolve => { resolveTask = resolve; }),
      play: async clip => {
        played.push(clip);
        if (clip === "intro") await new Promise<void>(resolve => { finishIntro = resolve; });
      },
      isCurrent: () => true, taskStillWanted: () => wanted, onConfirmationComplete: () => {},
    });
    if (shouldSupersedeQueuedVoiceCue("activation")) wanted = false;
    resolveTask("task clip");
    finishIntro();
    await run;
    assert.deepEqual(played, ["intro", "task clip"]);
    assert.equal(shouldSupersedeQueuedVoiceCue("return"), true);
    assert.equal(shouldSupersedeQueuedVoiceCue("return-retry"), true);
  });
}
