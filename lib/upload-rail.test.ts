import assert from "node:assert/strict";
import test from "node:test";
import {
  fillTransform,
  LEVEL_MAX_SPEED,
  levelSettled,
  shownPercent,
  stepLevel,
  stripSlots,
  waveLine,
  wavePath,
  type LevelState,
} from "./upload-rail";

function run(start: LevelState, target: number, seconds: number, fps = 60): { state: LevelState; frames: LevelState[] } {
  let state = start;
  const frames: LevelState[] = [];
  for (let i = 0; i < Math.round(seconds * fps); i += 1) {
    state = stepLevel(state, target, 1 / fps);
    frames.push(state);
  }
  return { state, frames };
}

test("a jump from 0 to 100 eases instead of snapping", () => {
  const { frames } = run({ value: 0, velocity: 0 }, 100, 3);
  assert.ok(frames[0].value < 3, `first frame moved ${frames[0].value}`);
  assert.ok(frames[29].value < 60, `half a second in is ${frames[29].value}`);
  assert.ok(frames.at(-1)!.value > 99.9);
});

test("the level never passes the target and never moves backwards while rising", () => {
  const { frames } = run({ value: 10, velocity: 0 }, 40, 3);
  for (let i = 1; i < frames.length; i += 1) {
    assert.ok(frames[i].value <= 40);
    assert.ok(frames[i].value >= frames[i - 1].value);
  }
});

test("speed stays under the cap", () => {
  const { frames } = run({ value: 0, velocity: 0 }, 100, 3);
  let prev = 0;
  for (const frame of frames) {
    assert.ok((frame.value - prev) * 60 <= LEVEL_MAX_SPEED * 1.05, `speed ${(frame.value - prev) * 60}`);
    prev = frame.value;
  }
});

test("it eases back down when the total grows", () => {
  const { state } = run({ value: 80, velocity: 0 }, 30, 3);
  assert.ok(Math.abs(state.value - 30) < 0.05);
});

test("a long pause (background tab) does not leap", () => {
  const state = stepLevel({ value: 0, velocity: 0 }, 100, 5);
  assert.ok(state.value < 15, `one long frame moved ${state.value}`);
});

test("settled only when close and slow", () => {
  assert.equal(levelSettled({ value: 50, velocity: 0 }, 50), true);
  assert.equal(levelSettled({ value: 49, velocity: 0 }, 50), false);
  assert.equal(levelSettled({ value: 50, velocity: 3 }, 50), false);
});

test("shown percent follows the eased level but never beats the real one", () => {
  assert.equal(shownPercent(42.4, 60), 42);
  assert.equal(shownPercent(99.8, 99), 99);
  assert.equal(shownPercent(100, 100), 100);
  assert.equal(shownPercent(-1, 0), 0);
});

test("fill transform hides the wave at 0 and lifts it out at 100", () => {
  assert.equal(fillTransform(0, 16), "translate3d(0, calc(100% + 16px), 0)");
  assert.equal(fillTransform(100, 16), "translate3d(0, calc(0% + 0px), 0)");
  assert.equal(fillTransform(25, 16), "translate3d(0, calc(75% + 12px), 0)");
  assert.equal(fillTransform(150, 16), "translate3d(0, calc(0% + 0px), 0)");
});

test("strip shows every tile when they fit", () => {
  assert.deepEqual(stripSlots(3, 400, 36, 8), { shown: 3, hidden: 0 });
  assert.deepEqual(stripSlots(0, 400, 36, 8), { shown: 0, hidden: 0 });
});

test("strip turns the last slot into +N when they do not fit", () => {
  // 9 slots fit in 388px: 9 * 36 + 8 * 8 = 388.
  assert.deepEqual(stripSlots(9, 388, 36, 8), { shown: 9, hidden: 0 });
  assert.deepEqual(stripSlots(10, 388, 36, 8), { shown: 8, hidden: 2 });
  assert.deepEqual(stripSlots(40, 388, 36, 8), { shown: 8, hidden: 32 });
});

test("a very short strip still shows a +N tile", () => {
  assert.deepEqual(stripSlots(5, 10, 36, 8), { shown: 0, hidden: 5 });
});

test("wave tiles repeat seamlessly", () => {
  const d = wavePath(120, 20, 3, 2);
  const first = d.match(/^M([\d.]+) ([\d.]+)/)!;
  const line = waveLine(120, 3, 2);
  const last = line.split("L").at(-1)!.split(" ");
  assert.equal(first[1], "0");
  assert.equal(last[0], "120");
  assert.equal(first[2], last[1]);
  assert.ok(d.endsWith("L120 20L0 20Z"));
});

test("the crest starts at the requested height", () => {
  const line = waveLine(100, 4, 3);
  const ys = line
    .slice(1)
    .split("L")
    .map((pair) => Number(pair.split(" ")[1]));
  assert.equal(Math.min(...ys), 3);
  assert.equal(Math.max(...ys), 11);
});
