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

test("Chinese negative IP labels do not override separately stated IP evidence", (t) => {
  const original = { products: state.products, activeCategory: state.activeCategory };
  t.after(() => Object.assign(state, original));
  state.products = [
    ["not-residential", "非住宅IP"], ["not-native", "非原生 IP"],
    ["not-home", "非家宽"], ["not-dual", "并非双ISP"],
    ["not-true-home", "不是真实家宽"], ["traditional", "並非家寬 / 非雙 ISP"],
    ["not-family", "非家庭宽带"], ["not-local-home", "非本地住宅ISP家寬"],
    ["mixed", "非住宅IP，原生 IP"], ["mix-trad", "不是原生 IP / 住宅IP"],
    ["residential", "住宅IP"], ["native", "原生 IP"],
    ["home", "真家宽"], ["dual", "双ISP"],
    ["unrelated-neg", "非限流住宅IP"], ["africa", "非洲住宅IP"],
    ["english-mixed", "Non-residential, Native IPv4"], ["english-neg", "Non-native IP"]
  ].map(([id, name], index) => normalizeProduct({ id, name, status: "available" }, index));

  for (const [category, ids] of [
    ["pending", ["english-neg", "not-dual", "not-family", "not-home", "not-local-home", "not-native", "not-residential", "not-true-home", "traditional"]],
    ["residential", ["africa", "mix-trad", "residential", "unrelated-neg"]],
    ["native", ["english-mixed", "mixed", "native"]],
    ["home", ["home"]],
    ["dual-isp", ["dual"]]
  ]) {
    state.activeCategory = category;
    assert.deepEqual(visibleProducts().map(({ id }) => id).sort(), ids, category);
  }
});

test("traditional home broadband labels match their simplified categories", (t) => {
  const original = { products: state.products, activeCategory: state.activeCategory };
  t.after(() => Object.assign(state, original));
  const homes = ["真家寬", "家庭寬帶", "家裡雲", "家裏雲", "真實家寬", "真實住宅", "本地住宅 ISP 家寬"];
  state.products = [
    ...homes.map((name, index) => ({ id: "home-" + index, name })),
    ...homes.map((name, index) => ({ id: "negative-" + index, name: "並非" + name })),
    { id: "baseline", name: "普通家寬" },
    { id: "mixed", name: "並非家裡雲，原生 IP" }
  ].map((row, index) => normalizeProduct({ ...row, status: "available" }, index));
  for (const [category, ids] of [
    ["home", homes.map((_, i) => "home-" + i)],
    ["pending", homes.map((_, i) => "negative-" + i)],
    ["residential", ["baseline"]], ["native", ["mixed"]]
  ]) {
    state.activeCategory = category;
    assert.deepEqual(visibleProducts().map(({ id }) => id).sort(), ids, category);
  }
});
