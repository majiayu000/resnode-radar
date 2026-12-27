import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("inventory rows date the observed response, not the start of the monitor run", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "radar-observations-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "monitor"));
  const cards = '<div id="products"><div class="card"><h4>First</h4></div><div class="card"><h4>Second</h4></div></div>';
  const fixtures = [
    ["group", "whmcs_group", cards],
    ["wrap", "zlidc_product_wrap", '<div class="product-wrap-box"><h4 class="product-wrap-title">Third</h4></div>'],
    ["lagom", "lagom_product_list", '<div class="product"><h4>Fourth</h4><div class="price">$9 USD</div></div>'],
    ["failure", "whmcs_group", null]
  ];
  const origin = "https://catalog.invalid/";
  const sources = fixtures.map(([id, adapter]) => ({ id, provider: "Fixture", category: "home", adapter, url: origin + id }));
  writeFileSync(join(dir, "monitor/sources.json"), JSON.stringify(sources));
  const start = Date.UTC(2026, 0, 1);
  const bodies = Object.fromEntries(fixtures.map(([id, , body]) => [origin + id, body]));
  // Only the mock transport advances the clock; body completion is later than
  // header arrival. There are no sleeps, browser processes, or network calls.
  const mock = `
    import { mock } from "node:test";
    mock.timers.enable({ apis: ["Date"], now: ${start} });
    const bodies = ${JSON.stringify(bodies)};
    globalThis.fetch = async (url) => {
      if (!Object.hasOwn(bodies, url)) throw new Error("Unmapped fixture: " + url);
      mock.timers.tick(1000);
      if (bodies[url] === null) throw new Error("Offline fixture failure");
      return { url, ok: true, status: 200, headers: new Headers(),
        text: async () => { mock.timers.tick(4000); return bodies[url]; } };
    };
  `;
  const preload = join(dir, "transport.mjs");
  writeFileSync(preload, mock);
  const monitor = fileURLToPath(new URL("./monitor.mjs", import.meta.url));
  execFileSync(process.execPath, ["--import", preload, monitor], {
    cwd: dir, env: { ...process.env, MONITOR_CONCURRENCY: "1", MONITOR_FETCH_RETRIES: "0" }
  });
  const snapshot = JSON.parse(readFileSync(join(dir, "data/products.json"), "utf8"));
  assert.deepEqual(snapshot.products.filter((p) => p.status !== "error").map((p) => p.name).sort(),
    ["First", "Fourth", "Second", "Third"]);
  const observed = (id) => snapshot.products.filter((p) => p.sourceId === id).map((p) => p.fetchedAt);
  const at = (seconds) => new Date(start + seconds * 1000).toISOString();
  assert.deepEqual(observed("group"), [at(5), at(5)], "cards from the same response share an observation");
  assert.deepEqual(observed("wrap"), [at(10)]);
  assert.deepEqual(observed("lagom"), [at(15)]);
  assert.deepEqual(observed("failure"), [at(16)], "record when the no-response failure became known");
  assert.equal(snapshot.products.find((p) => p.sourceId === "failure").status, "error");
  assert.equal(snapshot.generatedAt, at(16), "snapshot was assembled after all sources settled");
});
