import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("parallel collection dates each row at its own body completion and waits for the last source", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "radar-parallel-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const names = ["slow", "fast", "queued"];
  mkdirSync(join(dir, "monitor"));
  writeFileSync(join(dir, "monitor/sources.json"), JSON.stringify(names.map(id => ({
    id, provider: "Fixture", category: "fixture", adapter: "whmcs_group", url: "https://fixture.invalid/" + id
  }))));
  const transport = join(dir, "transport.mjs");
  writeFileSync(transport, `
    import { mock } from "node:test";
    import { setImmediate as turn } from "node:timers/promises";
    mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) });
    let active = 0;
    globalThis.fetch = async url => {
      const id = new URL(url).pathname.slice(1);
      if (!["slow", "fast", "queued"].includes(id)) throw new Error("unmapped fixture");
      if (++active > 2) throw new Error("fixture concurrency exceeded");
      return { url, ok: true, status: 200, headers: new Headers(), text: async () => {
        for (let i = 0; i < (id === "slow" ? 3 : 1); i++) await turn();
        active--;
        mock.timers.tick(1000);
        return '<div id="products"><div class="card"><h4>' + id + '</h4></div></div>';
      }};
    };
  `);
  execFileSync(process.execPath, ["--import", transport, fileURLToPath(new URL("./monitor.mjs", import.meta.url))], {
    cwd: dir, env: { ...process.env, MONITOR_CONCURRENCY: "2", MONITOR_FETCH_RETRIES: "0" }, timeout: 15000
  });
  const snapshot = JSON.parse(readFileSync(join(dir, "data/products.json"), "utf8"));
  const at = sec => new Date(Date.UTC(2026, 0, 1, 0, 0, sec)).toISOString();
  assert.equal(snapshot.sourceCount, 3);
  assert.deepEqual(Object.fromEntries(snapshot.products.map(p => [p.sourceId, [p.name, p.fetchedAt]])), {
    slow: ["slow", at(3)], fast: ["fast", at(1)], queued: ["queued", at(2)]
  });
  assert.equal(snapshot.products.length, 3);
  assert.equal(snapshot.generatedAt, at(3));
});
