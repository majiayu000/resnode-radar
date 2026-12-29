import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

for (const name of ["aaitr", "lisahost"]) {
  const page = new URL("../reviews/" + name + ".html", import.meta.url);
  const html = readFileSync(page, "utf8");
  const beforeStyles = html.split('<link rel="stylesheet"')[0];

  for (const [label, saved, systemDark, expected] of [
    ["saved dark", "dark", false, "dark"],
    ["saved light", "light", true, "light"],
    ["system dark", null, true, "dark"],
    ["system light", null, false, "light"],
    ["blocked storage", undefined, true, "dark"],
    ["unknown stored value", "invalid", true, "dark"]
  ]) {
    test(name + " review theme before first paint: " + label, () => {
      const attrs = {};
      const context = {
        localStorage: { getItem(key) {
          assert.equal(key, "fff-ui-theme");
          if (saved === undefined) throw new Error("unavailable");
          return saved;
        } },
        matchMedia(query) {
          assert.equal(query, "(prefers-color-scheme: dark)");
          return { matches: systemDark };
        },
        document: { documentElement: { setAttribute(key, value) { attrs[key] = value; } } }
      };
      for (const [, attributes, inline] of beforeStyles.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        if (/\b(?:async|defer)\b|type=["']module["']/i.test(attributes)) continue;
        const src = attributes.match(/\bsrc="([^"]+)"/)?.[1];
        runInNewContext(src ? readFileSync(new URL(src, page), "utf8") : inline, context);
      }
      // styles.css defaults to light; only data-theme="dark" applies the dark palette.
      assert.equal(attrs["data-theme"] === "dark" ? "dark" : "light", expected);
    });
  }
}
