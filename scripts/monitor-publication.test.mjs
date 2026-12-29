import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const monitor = fileURLToPath(new URL("./monitor.mjs", import.meta.url));

function setup(t) {
  const cwd = mkdtempSync(join(tmpdir(), "radar-publish-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "monitor"));
  const row = { id: "fixture", provider: "Fixture", category: "test",
    adapter: "lagom_product_list", url: "https://example.invalid/catalog" };
  writeFileSync(join(cwd, "monitor/sources.json"), JSON.stringify([row]));
  writeFileSync(join(cwd, "fixture.mjs"), `
    import { readFileSync } from "node:fs";
    globalThis.fetch = async () => {
      const response = new Response(readFileSync("cards.html", "utf8"));
      Object.defineProperty(response, "url", { value: "https://example.invalid/catalog" });
      return response;
    };
  `);
  function run(names) {
    writeFileSync(join(cwd, "cards.html"), names.map((name) =>
      '<div class="product"><h3>' + name + '</h3><div class="price">$9</div>' +
      '<a href="/store/site/plan">Order</a></div>').join(""));
    const result = spawnSync(process.execPath, ["--import", join(cwd, "fixture.mjs"), monitor], {
      cwd, encoding: "utf8", env: { ...process.env, MONITOR_FETCH_RETRIES: "0" }
    });
    assert.ifError(result.error);
    return result;
  }
  const destination = join(cwd, "data/products.json");
  return { cwd, destination, run };
}

test("an invalid refresh keeps the last accepted snapshot", (t) => {
  const { cwd, destination, run } = setup(t);
  const first = run(["Original"]);
  assert.equal(first.status, 0, first.stderr);
  const previous = readFileSync(destination, "utf8");

  // Two cards resolve to the same ID although summary and coverage agree.
  const rejected = run(["First duplicate", "Second duplicate"]);
  assert.equal(readFileSync(destination, "utf8"), previous, "invalid refresh overwrote previous snapshot");
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /duplicate product id/);
  assert.deepEqual(readdirSync(join(cwd, "data")), ["products.json"]);
});

test("an invalid first run leaves the public snapshot absent", (t) => {
  const { destination, run } = setup(t);
  const rejected = run(["First duplicate", "Second duplicate"]);
  assert.equal(existsSync(destination), false);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /duplicate product id/);
});

test("a reader with an open file sees one complete generation through a valid refresh", (t) => {
  const { cwd, destination, run } = setup(t);
  const first = run(["Original"]);
  assert.equal(first.status, 0, first.stderr);
  const previous = readFileSync(destination, "utf8");

  // A file already being served must stay intact while the next generation
  // becomes visible to new readers.
  const reader = openSync(destination, "r");
  try {
    const next = run(["Replacement"]);
    assert.equal(next.status, 0, next.stderr);
    assert.equal(JSON.parse(readFileSync(destination, "utf8")).products[0].name, "Replacement");
    assert.equal(readFileSync(reader, "utf8"), previous);
  } finally {
    closeSync(reader);
  }
  assert.deepEqual(readdirSync(join(cwd, "data")), ["products.json"]);
});

test("a failed final rename cleans the staged snapshot and permits a later refresh", (t) => {
  const { cwd, destination, run } = setup(t);
  // A nonempty directory is an obstruction even when the process runs as root.
  mkdirSync(destination, { recursive: true });
  const marker = join(destination, "keep");
  writeFileSync(marker, "untouched");
  const failed = run(["Replacement"]);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /\bsyscall:\s*['"]rename['"]/, failed.stderr);
  assert.doesNotMatch(failed.stdout, /Wrote data\/products\.json/);
  assert.equal(readFileSync(marker, "utf8"), "untouched");
  assert.deepEqual(readdirSync(join(cwd, "data")), ["products.json"]);

  rmSync(destination, { recursive: true });
  const retried = run(["Replacement"]);
  assert.equal(retried.status, 0, retried.stderr);
  assert.equal(JSON.parse(readFileSync(destination, "utf8")).products[0].name, "Replacement");
  assert.deepEqual(readdirSync(join(cwd, "data")), ["products.json"]);
});
