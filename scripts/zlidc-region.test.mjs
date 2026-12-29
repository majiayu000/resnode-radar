import assert from "node:assert/strict";
import { test } from "node:test";
import { parseZlidcProductWrap } from "./adapters/zlidc-product-wrap.mjs";

const catalog = { id: "zlidc-globe-dual-isp-seo", provider: "ZLIDC",
  adapter: "zlidc_product_wrap", category: "home", regionHint: "全球", url: "https://example.invalid/cart.php" };
function regions(names, source = catalog) {
  const html = names.map((name) => '<div class="product-wrap-box"><h3 class="product-wrap-title">' +
    name + '</h3></div>').join("");
  const rows = parseZlidcProductWrap(source, { html }, "2026-01-01T00:00:00Z", {
    cleanText: (value) => (value ?? "").trim(), parsePriceValue: () => null,
    manualConfirmationPattern: /preorder/i
  });
  return rows.map((row) => row.region);
}

test("ZLIDC global catalog uses the advertised market in a known plan title", () => {
  assert.deepEqual(regions(["US-ISP SEO", "HK-ISP SEO-1", "JP-ISP SEO", "UK-ISP SEO",
    "ID-ISP SEO-1", "XX-ISP SEO", "US-ISP SEO and JP", ""]), [
    "美国", "香港", "日本", "英国", "印度尼西亚", "全球", "全球", "全球"
  ]);
});

test("a different catalog or more specific source region keeps its configured hint", () => {
  assert.deepEqual(regions(["JP-ISP SEO"], { ...catalog, id: "other-catalog" }), ["全球"]);
  assert.deepEqual(regions(["JP-ISP SEO"], { ...catalog, regionHint: "东京" }), ["东京"]);
  assert.deepEqual(regions(["JP-ISP SEO"], { ...catalog, regionHint: null }), [null]);
});
