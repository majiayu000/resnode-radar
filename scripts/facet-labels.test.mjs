import assert from "node:assert/strict";
import { test } from "node:test";
import { facetValue, filteredProducts, visibleProducts } from "../filter.js";
import { normalizeProduct } from "../product.js";
import { state } from "../state.js";

test("padded provider and region labels share a selectable facet", (t) => {
  const before = { products: state.products, filters: state.filters, activeCategory: state.activeCategory };
  t.after(() => Object.assign(state, before));
  state.activeCategory = "all";
  state.filters = { search: "", region: "", provider: "", status: "", ipType: "", price: "" };
  state.products = [
    ["a", "East", "Sample"], ["b", " East ", " Sample\t"],
    ["c", "   ", "\u00a0"], ["d", "West", "all"]
  ].map(([id, region, provider], i) => normalizeProduct({ id, region, provider }, i));

  for (const [key, chosen, values] of [
    ["region", "East", ["East", "East", "", "West"]],
    ["provider", "Sample", ["Sample", "Sample", "", "all"]]
  ]) {
    assert.deepEqual(filteredProducts(key).map(facetValue[key]), values);
    state.filters[key] = chosen;
    assert.deepEqual(filteredProducts().map((p) => p.id), ["a", "b"]);
    state.filters[key] = "";
  }
  state.filters.provider = "all";
  assert.deepEqual(filteredProducts().map((p) => p.id), ["d"]);
  state.filters.provider = "";
  assert.equal(filteredProducts().length, 4);
  assert.equal(state.products[1].region, " East ");
});

test("sorting by region uses the same trimmed labels as the region filter", (t) => {
  const before = { products: state.products, activeSort: state.activeSort };
  t.after(() => Object.assign(state, before));
  state.activeSort = "region";
  const rows = [
    ["b-east", "\u00a0East "], ["w-west", " West\t"],
    ["a-east", "East"], ["n-north", "North"]
  ].map(([id, region], i) => normalizeProduct({ id, region }, i));
  for (const products of [rows, [...rows].reverse()]) {
    state.products = products;
    assert.deepEqual(visibleProducts().map(({ id }) => id), ["a-east", "b-east", "n-north", "w-west"]);
  }
});
