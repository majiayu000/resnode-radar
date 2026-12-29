import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("one transport retry recovers an interrupted body and leaves exhausted inventory unknown", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "resnode-retries-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "monitor"));
  const sources = ["recovered", "exhausted", "gone"].map((id, i) => ({
    id, provider: "Fixture", category: "test", adapter: "vircs_inertia_product",
    url: "https://catalog.invalid/products/" + (i + 1)
  }));
  writeFileSync(join(cwd, "monitor/sources.json"), JSON.stringify(sources));
  const preload = join(cwd, "transport.mjs");
  writeFileSync(preload, `
    import { writeFileSync } from "node:fs";
    const [recovered, exhausted, gone] = ${JSON.stringify(sources.map((s) => s.url))};
    const counts = {};
    globalThis.fetch = async (url) => {
      if (![recovered, exhausted, gone].includes(url)) throw new Error("Unexpected URL: " + url);
      const count = counts[url] = (counts[url] ?? 0) + 1;
      writeFileSync("calls.json", JSON.stringify(counts));
      if (url === exhausted && count > 1) throw new Error("Final connection failure");
      const status = url === gone ? 404 : 200;
      return { url, status, ok: status === 200, headers: new Headers(), text: async () => {
        if (url === gone) return "Not found";
        if (count === 1) throw new Error("Body interrupted after headers");
        const data = { data: { id: 1, name: "Recovered plan", payable: true }, available: 7 };
        return '<script data-page="app" type="application/json">' + JSON.stringify({ props: { data } }) + '</script>';
      } };
    };
  `);
  const monitor = fileURLToPath(new URL("./monitor.mjs", import.meta.url));
  execFileSync(process.execPath, ["--import", preload, monitor], {
    cwd, env: { ...process.env, MONITOR_FETCH_RETRIES: "1", MONITOR_CONCURRENCY: "3" }, timeout: 15_000
  });
  const calls = JSON.parse(readFileSync(join(cwd, "calls.json"), "utf8"));
  assert.deepEqual(sources.map((s) => calls[s.url]), [2, 2, 1]);
  const snapshot = JSON.parse(readFileSync(join(cwd, "data/products.json"), "utf8"));
  const rows = Object.fromEntries(snapshot.products.map((p) => [p.sourceId, p]));
  assert.deepEqual([rows.recovered.status, rows.recovered.stockCount, rows.recovered.httpStatus], ["available", 7, 200]);
  assert.deepEqual([rows.exhausted.status, rows.exhausted.stockCount, rows.exhausted.httpStatus, rows.exhausted.error],
    ["error", null, null, "Final connection failure"]);
  assert.deepEqual([rows.gone.status, rows.gone.stockCount, rows.gone.httpStatus], ["error", null, 404]);
  assert.deepEqual([snapshot.sourceCount, snapshot.summary.total, snapshot.summary.available, snapshot.summary.error], [3, 3, 1, 2]);
});
