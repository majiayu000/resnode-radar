import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

for (const name of ["aaitr", "lisahost"]) {
  const page = new URL("../reviews/" + name + ".html", import.meta.url);
  const html = readFileSync(page, "utf8");
  const beforeStyles = html.split('<link rel="stylesheet"')[0];

  function runPage(context) {
    for (const [, attributes, inline] of beforeStyles.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (/\b(?:async|defer)\b|type=["']module["']/i.test(attributes)) continue;
      const src = attributes.match(/\bsrc="([^"]+)"/)?.[1];
      runInNewContext(src ? readFileSync(new URL(src, page), "utf8") : inline, context);
    }
  }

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
        addEventListener() {},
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
      runPage(context);
      // styles.css defaults to light; only data-theme="dark" applies the dark palette.
      assert.equal(attrs["data-theme"] === "dark" ? "dark" : "light", expected);
    });
  }

  test(name + " restored review reads the current theme without a reload", () => {
    const listeners = {};
    let saved = "light", systemDark = false, blocked = false;
    const paints = [];
    runPage({
      addEventListener(type, listener) { listeners[type] = listener; },
      localStorage: { getItem() {
        if (blocked) throw new Error("unavailable");
        return saved;
      } },
      matchMedia: () => ({ matches: systemDark }),
      document: { documentElement: { setAttribute(attr, value) {
        assert.equal(attr, "data-theme");
        paints.push(value);
      } } }
    });
    // Initial pageshow must not repeat the pre-paint write.
    listeners.pageshow?.({ persisted: false });
    assert.deepEqual(paints, ["light"]);
    // The user chose dark on the dashboard while this document was cached.
    saved = "dark";
    listeners.pageshow?.({ persisted: true });
    assert.deepEqual(paints, ["light", "dark"]);
    // Removing the override or losing storage access restores system preference.
    saved = null;
    listeners.pageshow?.({ persisted: true });
    systemDark = true;
    blocked = true;
    listeners.pageshow?.({ persisted: true });
    assert.deepEqual(paints, ["light", "dark", "light", "dark"]);
  });
}
