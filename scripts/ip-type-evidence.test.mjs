import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeProduct } from "../product.js";
import { visibleProducts } from "../filter.js";
import { state } from "../state.js";

test("source failures remain visible without counting as observed IP types", (t) => {
  const original = { products: state.products, activeCategory: state.activeCategory };
  t.after(() => Object.assign(state, original));
  state.products = [
    { id: "failed", status: "error", route: "AT&T 住宅宽带" },
    { id: "blocked", status: "blocked", route: "真家宽 / 双 ISP" },
    { id: "off-sale", status: "unavailable", route: "双 ISP" },
    { id: "snapshot", status: "available", name: "Residential plan",
      raw: { strategy: "reader_snapshot", official: { outcome: "blocked" } } }
  ].map(normalizeProduct);

  for (const [category, ids] of [
    ["all", ["blocked", "failed", "off-sale", "snapshot"]],
    ["pending", ["blocked", "failed"]],
    ["home", []],
    ["dual-isp", ["off-sale"]],
    ["residential", ["snapshot"]]
  ]) {
    state.activeCategory = category;
    assert.deepEqual(visibleProducts().map(({ id }) => id).sort(), ids, category);
  }
});

test("English IP labels are not evidence inside other words or non- compounds", (t) => {
  const original = { products: state.products, activeCategory: state.activeCategory };
  t.after(() => Object.assign(state, original));
  state.products = [
    ["route", "Alternative route"], ["dc", "Nonresidential VPS"], ["neg", "Non-native IP"],
    ["mixed", "Non-residential, Native IPv4"], ["compact", "RESIDENTIALIPv6"],
    ["native", "NativeIP"], ["zh", "原生 IP"]
  ].map(([id, name], index) => normalizeProduct({ id, name, status: "available" }, index));

  for (const [category, ids] of [
    ["pending", ["dc", "neg", "route"]],
    ["residential", ["compact"]],
    ["native", ["mixed", "native", "zh"]]
  ]) {
    state.activeCategory = category;
    assert.deepEqual(visibleProducts().map(({ id }) => id).sort(), ids, category);
  }
});
