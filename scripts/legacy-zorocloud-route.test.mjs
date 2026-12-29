import assert from "node:assert/strict";
import test from "node:test";
import { normalizeProduct } from "../product.js";

const old = { provider: "ZoroCloud", adapter: "lagom_product_list", sourceId: "zoro-us-4837-isp",
  name: "UK-9929-Plus", region: "美国", route: "4837 原生双 ISP", status: "available" };

test("legacy ZoroCloud locations and routes use the recorded carrier evidence", () => {
  for (const [features, region, route] of [
    [{ 电信: "回程 9929｜英国", 联通: "双程 9929｜英国", 移动: "回程 9929｜英国" },
      "英国", "电信：回程 9929｜英国 / 联通：双程 9929｜英国 / 移动：回程 9929｜英国"],
    [{ 电信: "直连|日本" }, "日本", "电信：直连|日本"],
    [{ 电信: "直连｜英国", 联通: "直连｜日本" }, null, "电信：直连｜英国 / 联通：直连｜日本"],
    [{ 电信: "直连｜英国", 移动: "直连" }, null, "电信：直连｜英国 / 移动：直连"],
    [{}, null, null]
  ]) {
    const raw = { ...old, raw: { features } };
    const view = normalizeProduct(raw, 0);
    assert.equal(view.region, region);
    assert.equal(view.route, route);
    if (route) assert.ok(view._searchText.includes(route.normalize("NFKC")));
    assert.ok(!view._searchText.includes("4837"));
    assert.equal(raw.region, old.region);
    assert.equal(raw.route, old.route);
  }
});

test("other sources, failed observations and corrected projections keep their own values", () => {
  for (const patch of [
    { provider: "Other" }, { adapter: "other" }, { sourceId: "other" }, { region: "日本" },
    { route: "独立线路" }, { status: "blocked" }, { status: "error" }
  ]) {
    const raw = { ...old, ...patch, raw: { features: { 电信: "回程 9929｜英国" } } };
    const view = normalizeProduct(raw, 0);
    assert.equal(view.region, raw.region);
    assert.equal(view.route, raw.route);
  }
});
