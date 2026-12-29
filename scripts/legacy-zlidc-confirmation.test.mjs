import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeProduct } from "../product.js";

const legacyNote = "ZLIDC SEO/ISP product page; stock may require support confirmation for pre-order products";
const ordinary = {
  id: "zlidc-pid-848", provider: "ZLIDC", adapter: "zlidc_product_wrap", name: "US-ISP SEO",
  status: "available", note: legacyNote, orderUrl: "https://provider.example/cart.php?a=add&pid=848",
  evidence: "ZLIDC product-wrap order link found; pid=848", raw: { features: {} },
  riskTags: [{ value: "order-only" }, { value: "manual-confirm" }]
};
const warnings = (row) => row.riskTags.map((tag) => tag.value);

test("legacy ZLIDC catalog caveats do not warn on individual plans", () => {
  const row = normalizeProduct(ordinary, 0);
  assert.deepEqual(warnings(row), ["order-only"]);
  assert.equal(row.note, "ZLIDC SEO/ISP product page");
  assert.equal(row._searchText.includes("pre-order"), false);
  assert.equal(row.orderUrl, ordinary.orderUrl);
  assert.equal(ordinary.note, legacyNote);
  assert.deepEqual(warnings(ordinary), ["order-only", "manual-confirm"]);
});

test("keep independent plan evidence and leave other records untouched", () => {
  for (const extra of [{ name: "HK pre-order" }, { raw: { features: { Delivery: "需客服确认" } } },
    { note: "Requires support confirmation" }, { provider: "other" }, { adapter: "other" }, { status: "blocked" }]) {
    const source = { ...ordinary, ...extra };
    const row = normalizeProduct(source, 0);
    assert.deepEqual(warnings(row), warnings(source));
    if (!("name" in extra || "raw" in extra)) assert.equal(row.note, source.note);
  }
});
