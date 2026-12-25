import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const validator = fileURLToPath(new URL("./validate-monitor-data.mjs", import.meta.url));
const summary = { total: 2, available: 1, unavailable: 0, unknown: 0, blocked: 1, error: 0 };
const product = {
  id: "test-available", sourceId: "test", provider: "Fixture", category: "home",
  adapter: "fixture", sourceUrl: "https://example.invalid/store", fetchedAt: "2026-01-01T12:00:00Z",
  status: "available", statusLabel: "available", evidence: "fixture order entry",
  orderUrl: "https://example.invalid/order", riskTags: [{ value: "order-only", label: "order only", severity: "medium" }],
  evidenceLevel: { value: "official-order", label: "order entry", className: "is-official" }
};
const products = [product, {
  ...product, id: "test-blocked", status: "blocked", statusLabel: "blocked", evidence: "fixture blocked",
  orderUrl: null, evidenceLevel: { value: "blocked", label: "blocked", className: "is-blocked" }
}];

test("publication validator reconciles summary with product rows", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "resnode-summary-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "data"));
  for (const [name, counters, expectedError] of [
    ["matching counts", summary, null],
    ["missing summary", undefined, "summary must be an object"],
    ["array summary", [], "summary must be an object"],
    ["wrong total", { ...summary, total: 3 }, "summary.total"],
    ["swapped statuses with correct total", { ...summary, available: 2, blocked: 0 }, "summary.blocked"],
    ["missing zero count", { ...summary, unknown: undefined }, "summary.unknown"],
    ["numeric string", { ...summary, error: "0" }, "summary.error"]
  ]) {
    await t.test(name, () => {
      const payload = { schemaVersion: 1, generatedAt: product.fetchedAt, sourceCount: 1, products, summary: counters };
      writeFileSync(join(dir, "data/products.json"), JSON.stringify(payload));
      const result = spawnSync(process.execPath, [validator], { cwd: dir, encoding: "utf8" });
      assert.ifError(result.error);
      assert.equal(result.status, expectedError ? 1 : 0, result.stderr || result.stdout);
      if (expectedError) assert.ok(result.stderr.includes(expectedError), result.stderr);
      else assert.match(result.stdout, /Validated 2 monitor records/);
    });
  }
});

test("available rows without an order link need a positive integer stock count", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "resnode-stock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "data"));
  for (const stockCount of [null, undefined, 0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, "3", true]) {
    const row = { ...product, orderUrl: null, stockCount };
    const payload = { schemaVersion: 1, generatedAt: row.fetchedAt, sourceCount: 1, products: [row], summary: { ...summary, total: 1, blocked: 0 } };
    writeFileSync(join(dir, "data/products.json"), JSON.stringify(payload));
    const result = spawnSync(process.execPath, [validator], { cwd: dir, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 1, `stockCount=${JSON.stringify(stockCount)}`);
    assert.match(result.stderr, /orderUrl or a positive integer stockCount/);
  }
});
