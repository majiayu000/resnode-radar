import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const blocks = new Map([...css.matchAll(/^([^/{\n][^{\n]*?)\s*\{([^{}]*)\}/gm)]
  .map(([, selector, body]) => [selector.trim(), body]));
function declaration(selector, property) {
  const value = blocks.get(selector)?.match(new RegExp("(?:^|;)\\s*" + property + "\\s*:\\s*([^;]+);"))?.[1].trim();
  assert.ok(value, selector + " must declare " + property);
  return value;
}
function luminance(hex) {
  assert.match(hex, /^#[\da-f]{6}$/i);
  const rgb = hex.slice(1).match(/../g).map(part => parseInt(part, 16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}
for (const theme of [":root", '[data-theme="dark"]']) {
  for (const state of ["available", "unavailable", "unknown", "blocked", "error"]) {
    test(theme + " " + state + " inventory badge text has at least 4.5:1 contrast", () => {
      const selector = ".chip-status.is-" + state;
      function color(property) {
        const value = declaration(selector, property);
        const token = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
        return luminance(token ? declaration(theme, token) : value);
      }
      const [low, high] = [color("color"), color("background")].sort((a, b) => a - b);
      const ratio = (high + 0.05) / (low + 0.05);
      assert.ok(ratio >= 4.5, selector + " contrast: " + ratio.toFixed(2) + ":1");
    });
  }
}
