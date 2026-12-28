import assert from "node:assert/strict";
import test from "node:test";
import { normalizeProduct } from "../product.js";

const hint = "双 ISP 住宅 IP";
const legacy = {
  provider: "YINNET", adapter: "lagom_product_list", sourceId: "yinnet-kr-dual-isp",
  name: "Fixture plan", status: "unknown", route: hint, raw: { features: { 線路: "國際綫路" } }
};

test("legacy YINNET plan route is visible and searchable without changing its IP category", () => {
  for (const [sourceId, label] of [
    ["yinnet-kr-dual-isp", "線路"], ["yinnet-jp-dual-isp", "线路"], ["yinnet-jp-dual-isp", "綫路"]
  ]) {
    const row = { ...legacy, sourceId, raw: { features: { [label]: "國際綫路" } } };
    const view = normalizeProduct(row, 0);
    assert.equal(view.route, "國際綫路");
    assert.ok(view._searchText.includes("國際綫路"));
    assert.equal(view._ipType.value, "dual-isp");
    assert.equal(row.route, hint);
  }
});

test("unrelated, failed, and already corrected route projections are unchanged", () => {
  for (const changes of [
    { provider: "Other" }, { adapter: "other" }, { sourceId: "other" },
    { status: "blocked" }, { status: "error" }, { route: "Corrected route" },
    { raw: { features: { 線路: " " } } }, { raw: {} }
  ]) {
    const row = { ...legacy, ...changes };
    assert.equal(normalizeProduct(row, 0).route, row.route);
  }
});
