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

test("available Reader rows without checkout require a positive snapshot heading", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "resnode-reader-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "data"));
  const reader = {
    ...product, adapter: "aaitr_store", orderUrl: null, stockCount: null,
    evidenceLevel: { value: "snapshot", label: "第三方快照", className: "is-snapshot" },
    raw: { strategy: "reader_snapshot", sourcePageUrl: product.sourceUrl, stockLabel: "Plenty in Stock" }
  };
  for (const [patch, valid] of [
    [{}, true],
    [{ raw: { ...reader.raw, stockLabel: "库存充足" } }, true],
    [{ raw: { ...reader.raw, stockLabel: "Not in Stock" } }, false],
    [{ raw: { ...reader.raw, stockLabel: "Sold Out" } }, false],
    [{ raw: { ...reader.raw, stockLabel: "" } }, false],
    [{ raw: { ...reader.raw, strategy: "direct_http" } }, false],
    [{ adapter: "fixture" }, false],
    [{ evidenceLevel: product.evidenceLevel }, false]
  ]) {
    const row = { ...reader, ...patch };
    const payload = { schemaVersion: 1, generatedAt: row.fetchedAt, sourceCount: 1,
      products: [row], summary: { ...summary, total: 1, blocked: 0 } };
    writeFileSync(join(dir, "data/products.json"), JSON.stringify(payload));
    const result = spawnSync(process.execPath, [validator], { cwd: dir, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, valid ? 0 : 1, JSON.stringify(patch) + ": " + result.stderr);
  }
});

test("publication validator accounts for each configured source, including failures", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "resnode-source-coverage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "data"));
  mkdirSync(join(dir, "monitor"));
  const failed = { ...products[1], sourceId: "failed" };
  const both = [product, failed];
  for (const [name, rows, count, ids, diagnostic] of [
    ["multiple products from one source", products, 1, ["test"], null],
    ["failed source is represented", both, 2, ["test", "failed"], null],
    ["missing source count", both, undefined, ["test", "failed"], "sourceCount must be 2"],
    ["string source count", both, "2", ["test", "failed"], "sourceCount must be 2"],
    ["undercount", both, 1, ["test", "failed"], "sourceCount must be 2"],
    ["row count used as source count", products, 2, ["test"], "sourceCount must be 1"],
    ["source omitted with matching snapshot counters", products, 1, ["test", "missing"], "missing records for configured source: missing"],
    ["source substituted without changing counts", both, 2, ["test", "missing"], "records for unconfigured source: failed"],
    ["whitespace row source", [product, { ...failed, sourceId: " " }], 2, ["test", "failed"], "nonempty string sourceId"],
    ["duplicate config IDs", products, 1, ["test", "test"], "duplicate configured source id: test"],
    ["blank config ID", products, 1, ["test", ""], "configured source must have a nonempty string id"]
  ]) {
    await t.test(name, () => {
      const data = { schemaVersion: 1, generatedAt: product.fetchedAt, sourceCount: count, products: rows, summary };
      writeFileSync(join(dir, "data/products.json"), JSON.stringify(data));
      writeFileSync(join(dir, "monitor/sources.json"), JSON.stringify(ids.map((id) => ({ id }))));
      const result = spawnSync(process.execPath, [validator, "--check-sources"], { cwd: dir, encoding: "utf8" });
      assert.ifError(result.error);
      assert.equal(result.status, diagnostic ? 1 : 0, result.stderr || result.stdout);
      if (diagnostic) assert.ok(result.stderr.includes(diagnostic), result.stderr);
    });
  }
});

test("publication requires distinct product IDs even when all source and summary counts agree", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "resnode-product-ids-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "data"));
  mkdirSync(join(dir, "monitor"));
  for (const [name, second, diagnostic] of [
    ["different IDs from the same source", products[1], null],
    ["different IDs from different sources", { ...products[1], sourceId: "other" }, null],
    ["repeated ID in one source", { ...products[1], id: product.id }, "duplicate product id: test-available"],
    ["repeated ID across sources", { ...products[1], id: product.id, sourceId: "other" }, "duplicate product id: test-available"],
    ["whitespace ID", { ...products[1], id: " " }, "product id must be a nonempty string"],
    ["numeric ID", { ...products[1], id: 7 }, "product id must be a nonempty string"]
  ]) {
    await t.test(name, () => {
      const rows = [product, second];
      const sources = Array.from(new Set(rows.map((row) => row.sourceId)), (id) => ({ id }));
      const data = { schemaVersion: 1, generatedAt: product.fetchedAt, sourceCount: sources.length, products: rows, summary };
      writeFileSync(join(dir, "data/products.json"), JSON.stringify(data));
      writeFileSync(join(dir, "monitor/sources.json"), JSON.stringify(sources));
      const result = spawnSync(process.execPath, [validator, "--check-sources"], { cwd: dir, encoding: "utf8" });
      assert.ifError(result.error);
      assert.equal(result.status, diagnostic ? 1 : 0, result.stderr || result.stdout);
      if (diagnostic) assert.ok(result.stderr.includes(diagnostic), result.stderr);
    });
  }
});

test("a checkout URL cannot justify a false stock count", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "resnode-quantity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "data"));
  mkdirSync(join(dir, "monitor"));
  writeFileSync(join(dir, "monitor/sources.json"), JSON.stringify([{ id: product.sourceId }]));
  const precise = { value: "stock-count", label: "precise stock", className: "is-count" };
  const unavailable = { value: "unavailable", label: "unavailable", className: "is-unavailable" };
  for (const [name, patch, diagnostic] of [
    ["order only, absent count", {}, null],
    ["order only, null count", { stockCount: null }, null],
    ["positive precise count", { stockCount: 5, evidenceLevel: precise }, null],
    ["sold out with zero", { stockCount: 0, status: "unavailable", evidenceLevel: unavailable }, null],
    ["not payable despite remaining stock", { stockCount: 3, status: "unavailable", evidenceLevel: unavailable }, null],
    ["negative count with checkout", { stockCount: -1 }, "stockCount must be a nonnegative safe integer"],
    ["fractional count with checkout", { stockCount: 0.5 }, "stockCount must be a nonnegative safe integer"],
    ["unsafe count with checkout", { stockCount: Number.MAX_SAFE_INTEGER + 1 }, "stockCount must be a nonnegative safe integer"],
    ["string count with checkout", { stockCount: "5" }, "stockCount must be a nonnegative safe integer"],
    ["boolean count with checkout", { stockCount: true }, "stockCount must be a nonnegative safe integer"],
    ["precise badge without a count", { stockCount: null, evidenceLevel: precise }, "stock-count evidence requires"],
    ["available despite zero stock", { stockCount: 0 }, "contradicts zero stockCount"]
  ]) {
    await t.test(name, () => {
      const row = { ...product, ...patch };
      const counts = { total: 1, available: 0, unavailable: 0, unknown: 0, blocked: 0, error: 0, [row.status]: 1 };
      writeFileSync(join(dir, "data/products.json"), JSON.stringify({
        schemaVersion: 1, generatedAt: row.fetchedAt, sourceCount: 1, products: [row], summary: counts
      }));
      const result = spawnSync(process.execPath, [validator, "--check-sources"], { cwd: dir, encoding: "utf8" });
      assert.ifError(result.error);
      assert.equal(result.status, diagnostic ? 1 : 0, result.stderr || result.stdout);
      if (diagnostic) assert.ok(result.stderr.includes(diagnostic), result.stderr);
    });
  }
});

test("published order links must be absolute web URLs, even if stock is known", async () => {
  const { validateSnapshot } = await import("./snapshot-validation.mjs");
  for (const [orderUrl, stockCount, valid] of [
    ["mailto:orders@example.invalid", null, false], ["https://[", null, false],
    ["/store/group/plan", 2, false], [{ href: product.orderUrl }, 2, false],
    [product.orderUrl, null, true], [null, 2, true]
  ]) {
    const row = { ...product, orderUrl, stockCount };
    const payload = { schemaVersion: 1, generatedAt: row.fetchedAt, sourceCount: 1,
      products: [row], summary: { ...summary, total: 1, blocked: 0 } };
    assert.equal(validateSnapshot(payload).length === 0, valid, JSON.stringify(orderUrl));
  }
});

test("unknown validator arguments cannot silently check the default snapshot", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "resnode-validator-args-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "data"));
  mkdirSync(join(dir, "monitor"));
  writeFileSync(join(dir, "data/products.json"), JSON.stringify({
    schemaVersion: 1, generatedAt: product.fetchedAt, sourceCount: 1, products, summary
  }));
  writeFileSync(join(dir, "monitor/sources.json"), JSON.stringify([{ id: "test" }, { id: "missing" }]));
  writeFileSync(join(dir, "candidate.json"), "{}");

  for (const args of [["--check-source"], ["candidate.json"], ["--check-sources", "candidate.json"], [""]]) {
    const result = spawnSync(process.execPath, [validator, ...args], { cwd: dir, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 2, JSON.stringify(args));
    assert.match(result.stderr, /Unexpected argument:/);
    assert.match(result.stderr, /Usage:.*--check-sources/);
    assert.equal(result.stdout, "");
  }
});

test("publication validates UTF-8 bytes without treating a real replacement character as corruption", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "resnode-utf8-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "data"));
  mkdirSync(join(dir, "monitor"));
  const provider = "目录\uFFFD甲";
  const rows = products.map((row) => ({ ...row, provider }));
  const data = JSON.stringify({ schemaVersion: 1, generatedAt: product.fetchedAt,
    sourceCount: 1, products: rows, summary });
  const config = JSON.stringify([{ id: product.sourceId, provider }]);

  // The old lossy decoder mapped this byte back to the same provider name.
  function bytes(json, corrupt) {
    const encoded = Buffer.from(json);
    if (!corrupt) return encoded;
    const marker = Buffer.from("\uFFFD");
    const offset = encoded.indexOf(marker);
    assert.notEqual(offset, -1);
    return Buffer.concat([encoded.subarray(0, offset), Buffer.of(0xff), encoded.subarray(offset + marker.length)]);
  }

  for (const [label, badData, badConfig, checkConfig, expectedPath] of [
    ["literal replacement character", false, false, true, null],
    ["bad snapshot without config", true, false, false, "data/products.json"],
    ["bad snapshot with config", true, false, true, "data/products.json"],
    ["bad config", false, true, true, "monitor/sources.json"],
    ["unchecked config is not read", false, true, false, null]
  ]) {
    await t.test(label, () => {
      writeFileSync(join(dir, "data/products.json"), bytes(data, badData));
      writeFileSync(join(dir, "monitor/sources.json"), bytes(config, badConfig));
      const result = spawnSync(process.execPath, [validator, ...(checkConfig ? ["--check-sources"] : [])],
        { cwd: dir, encoding: "utf8" });
      assert.ifError(result.error);
      assert.equal(result.status, expectedPath ? 1 : 0, result.stderr || result.stdout);
      if (expectedPath) {
        assert.equal(result.stderr.trim(), expectedPath + " must contain valid UTF-8");
        assert.equal(result.stdout, "");
      } else {
        assert.match(result.stdout, /Validated 2 monitor records/);
      }
    });
  }
});

test("publication checks the original numeric token for precise inventory", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "resnode-exact-stock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "data"));
  mkdirSync(join(dir, "monitor"));
  writeFileSync(join(dir, "monitor/sources.json"), JSON.stringify([{ id: product.sourceId }]));
  for (const [token, valid, status = "available"] of [
    ["0.99999999999999999", false], ["1.0000000000000001", false], ["9007199254740990.9", false],
    ["100000000000000001e-17", false], ["1e-400", false, "unknown"], ["-1e-400", false, "unknown"],
    ["2.5", false], ["9007199254740992", false], ['"2"', false], ["0", true, "unknown"],
    ["0.000e-400", true, "unknown"], ["2", true], ["2.0000", true], ["250e-1", true],
    ["0.0012e4", true], ["9007199254740991", true], ["90071992547409910e-1", true]
  ]) {
    const row = { ...product, status, orderUrl: null, stockCount: "TOKEN",
      evidenceLevel: { value: status === "available" ? "stock-count" : "unverified", label: "fixture", className: "fixture" } };
    const counts = { ...summary, total: 1, available: 0, blocked: 0, [status]: 1 };
    const data = JSON.stringify({ schemaVersion: 1, generatedAt: row.fetchedAt, sourceCount: 1,
      products: [row], summary: counts }).replace('"stockCount":"TOKEN"', '"stockCount":' + token);
    writeFileSync(join(dir, "data/products.json"), data);
    for (const args of [[], ["--check-sources"]]) {
      const result = spawnSync(process.execPath, [validator, ...args], { cwd: dir, encoding: "utf8" });
      assert.ifError(result.error);
      assert.equal(result.status, valid ? 0 : 1, token + ": " + result.stderr);
      if (!valid) assert.match(result.stderr, /stockCount/);
      else assert.match(result.stdout, /Validated 1 monitor records/);
    }
  }
});
