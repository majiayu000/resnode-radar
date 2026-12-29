import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("back-to-top is removed from keyboard navigation while visually hidden", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const rule = (selector) => css.split("\n" + selector + " {")[1]?.split("}")[0] ?? "";
  assert.match(rule(".to-top"), /\bvisibility:\s*hidden\s*;/);
  assert.match(rule(".to-top.is-visible"), /\bvisibility:\s*visible\s*;/);
});
