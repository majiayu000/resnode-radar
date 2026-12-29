import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

test("the documented syntax check works with only Node on PATH and rejects invalid sources", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "radar check "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const nested = join(dir, "scripts", "two words");
  mkdirSync(nested, { recursive: true });
  const helper = new URL("./check-syntax.mjs", import.meta.url);
  if (existsSync(helper)) copyFileSync(helper, join(dir, "scripts", "check-syntax.mjs"));
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== "path"));
  env.PATH = dirname(process.execPath);
  const run = () => spawnSync(pkg.scripts.check, { cwd: dir, shell: true, env, encoding: "utf8" });
  const rootJs = join(dir, "root file.js");
  const deepMjs = join(nested, "nested file.mjs");
  for (const file of [rootJs, deepMjs]) writeFileSync(file, "export const value = 1;");
  writeFileSync(join(nested, "ignored.js"), "const = ;");
  const clean = run();
  assert.equal(clean.status, 0, clean.stderr);
  for (const file of [rootJs, deepMjs]) {
    writeFileSync(file, "const = ;");
    const bad = run();
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /SyntaxError/);
    writeFileSync(file, "export const value = 1;");
  }
});
