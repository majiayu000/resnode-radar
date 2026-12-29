import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];

for (const [label, saved, systemDark, expected] of [
  ["blocked storage, dark system", "blocked", true, "dark"],
  ["blocked storage, light system", "blocked", false, "light"],
  ["saved light overrides dark", "light", true, "light"],
  ["saved dark overrides light", "dark", false, "dark"],
  ["unrecognized saved value", "invalid", true, "dark"],
  ["no saved choice, dark system", null, true, "dark"],
  ["no saved choice, light system", null, false, "light"],
]) {
  test(`initial theme: ${label}`, () => {
    let theme;
    runInNewContext(script, {
      localStorage: { getItem() {
        if (saved === "blocked") throw new DOMException("Storage is unavailable", "SecurityError");
        return saved;
      } },
      matchMedia: () => ({ matches: systemDark }),
      document: { documentElement: { setAttribute(name, value) {
        assert.equal(name, "data-theme");
        theme = value;
      } } },
    });
    assert.equal(theme, expected);
  });
}
