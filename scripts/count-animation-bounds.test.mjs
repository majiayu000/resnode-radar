import assert from "node:assert/strict";
import { test } from "node:test";
import { countUp } from "../util.js";

test("inventory counters never display negative totals when the frame predates setup", (t) => {
  const frames = [];
  for (const [key, value] of Object.entries({
    performance: { now: () => 1000 },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (callback) => frames.push(callback)
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
  const observed = [];
  const node = { set textContent(text) { observed.push(text); } };
  countUp(node, 233);
  for (const timestamp of [992, 1000, 1325, 1650]) frames.shift()(timestamp);
  assert.deepEqual(observed, ["0", "0", "204", "233"]);
  assert.equal(frames.length, 0);
});
