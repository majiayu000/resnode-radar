import assert from "node:assert/strict";
import { test } from "node:test";
import { facetValue, filteredProducts } from "../filter.js";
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
