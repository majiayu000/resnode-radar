import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("the npm preview serves the checked-in site on loopback", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const args = pkg.scripts.serve.trim().split(/\s+/);
  assert.deepEqual(args, ["python3", "-m", "http.server", "4173", "--bind", "127.0.0.1"]);
});
