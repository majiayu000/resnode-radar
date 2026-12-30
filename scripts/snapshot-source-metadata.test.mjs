import assert from "node:assert/strict";
import { test } from "node:test";
import { validateSnapshot } from "./snapshot-validation.mjs";

const timestamp = "2026-01-01T00:00:00Z";
const east = { id: "east", provider: "Example East", category: "home", adapter: "fixture-east" };
const west = { id: "west", provider: "Example West", category: "native", adapter: "fixture-west" };
const sources = [east, west];

function row({ id: sourceId, ...metadata }, id) {
  return {
    id, sourceId, ...metadata, sourceUrl: "https://example.invalid/catalog",
    fetchedAt: timestamp, status: "unknown", statusLabel: "unknown", evidence: "fixture",
    evidenceLevel: { value: "unverified", label: "Unknown", className: "is-unknown" },
    riskTags: [{ value: "unknown-status", label: "Unknown", severity: "medium" }]
  };
}

const products = [row(east, "sku-east"), row(west, "sku-west")];
function snapshot(rows = products) {
  const summary = { total: rows.length, available: 0, unavailable: 0, unknown: 0, blocked: 0, error: 0 };
  for (const product of rows) summary[product.status]++;
  return { schemaVersion: 1, generatedAt: timestamp, sourceCount: 2, products: rows, summary };
}

test("publication attributes each row to the metadata of its own configured source", async (t) => {
  await t.test("matching metadata and multiple products per source", () => {
    assert.deepEqual(validateSnapshot(snapshot(), sources), []);
    assert.deepEqual(validateSnapshot(snapshot([...products, row(west, "sku-west-2")]), sources), []);
  });

  for (const field of ["provider", "category", "adapter"]) {
    await t.test("exchanges " + field + " despite matching source IDs and summary", () => {
      const swapped = products.map((product, i) => ({ ...product, [field]: products[1 - i][field] }));
      assert.deepEqual(validateSnapshot(snapshot(swapped), sources), [
        `product sku-east ${field} does not match configured source: east`,
        `product sku-west ${field} does not match configured source: west`
      ]);
    });
  }

  await t.test("misattributed failure is also rejected", () => {
    const failed = {
      ...products[0], provider: west.provider, status: "error", statusLabel: "error", error: "fixture failure",
      evidenceLevel: { value: "error", label: "error", className: "is-error" }
    };
    assert.deepEqual(validateSnapshot(snapshot([failed, products[1]]), sources), [
      "product sku-east provider does not match configured source: east"
    ]);
    assert.deepEqual(validateSnapshot(snapshot([{ ...failed, provider: east.provider }, products[1]]), sources), []);
  });

  await t.test("identical displayed providers can own different source IDs", () => {
    const another = { ...west, provider: east.provider };
    assert.deepEqual(validateSnapshot(snapshot([products[0], row(another, "sku-west")]), [east, another]), []);
  });

  await t.test("Reader sourcePageUrl may differ from configured catalog URL", () => {
    const reader = { ...west, adapter: "aaitr_store", url: "https://example.invalid/catalog" };
    const alternate = {
      ...row(reader, "sku-west"), sourceUrl: "https://example.invalid/alternate", status: "available",
      statusLabel: "In Stock", stockCount: null, orderUrl: null,
      evidenceLevel: { value: "snapshot", label: "Reader snapshot", className: "is-snapshot" },
      raw: { strategy: "reader_snapshot", sourcePageUrl: "https://example.invalid/alternate", stockLabel: "In Stock" }
    };
    assert.deepEqual(validateSnapshot(snapshot([products[0], alternate]), [east, reader]), []);
    for (const sourceUrl of ["catalog/plan", " ", "mailto:stock@example.invalid", 42]) {
      const broken = { ...alternate, sourceUrl, raw: { ...alternate.raw, sourcePageUrl: sourceUrl } };
      assert.deepEqual(validateSnapshot(snapshot([products[0], broken]), [east, reader]), [
        "product sku-west sourceUrl must be an absolute HTTP(S) URL"
      ]);
    }
  });

  await t.test("portable validation without config allows historical metadata", () => {
    const historical = [{ ...products[0], provider: "Older Name" }, products[1]];
    assert.deepEqual(validateSnapshot(snapshot(historical)), []);
    assert.deepEqual(validateSnapshot(snapshot(historical), sources.map(({ id }) => ({ id }))), []);
    assert.deepEqual(validateSnapshot(snapshot(historical), [{ id: east.id, category: east.category }, west]), []);
  });
});
