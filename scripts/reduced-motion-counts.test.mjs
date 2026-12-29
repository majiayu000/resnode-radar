import assert from "node:assert/strict";
import { test } from "node:test";
import { countUp } from "../util.js";

test("reduced motion writes the inventory totals without counting through other values", (t) => {
  const frames = [];
  let reduced = true;
  for (const [key, value] of Object.entries({
    matchMedia: (query) => ({ matches: query === "(prefers-reduced-motion: reduce)" && reduced }),
    requestAnimationFrame: (callback) => frames.push(callback)
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
  const totals = [233, 216, 10, 45];
  const nodes = totals.map(() => ({ textContent: "-" }));
  totals.forEach((total, i) => countUp(nodes[i], total));
  assert.deepEqual(nodes.map((node) => node.textContent), totals.map(String));
  assert.equal(frames.length, 0);

  reduced = false;
  countUp(nodes[0], 100);
  assert.equal(frames.length, 1);
  reduced = true;
  countUp(nodes[0], 0);
  assert.equal(nodes[0].textContent, "0");
  frames.shift()(performance.now() + 1000);
  assert.equal(nodes[0].textContent, "0");
  assert.equal(frames.length, 0);
});
