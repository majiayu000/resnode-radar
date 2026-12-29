import assert from "node:assert/strict";
import { test } from "node:test";
import sources from "../monitor/sources.json" with { type: "json" };
import { filteredProducts } from "../filter.js";
import { normalizeProduct } from "../product.js";
import { state } from "../state.js";

test("a mixed LisaHost catalog does not add a plan type to inventory searches", (t) => {
  const source = sources.find(({ id }) => id === "lisahost-tw-native-vps");
  const original = { products: state.products, search: state.filters.search };
  t.after(() => { state.products = original.products; state.filters.search = original.search; });
  state.products = ["VPS", "VDS"].map((type, index) => normalizeProduct({
    name: `台湾原生IP ${type}`, route: source.routeHint, region: source.regionHint,
    provider: source.provider, status: "unknown"
  }, index));
  for (const [query, names] of [
    ["台湾 VPS", ["台湾原生IP VPS"]], ["台湾 VDS", ["台湾原生IP VDS"]],
    ["原生", ["台湾原生IP VPS", "台湾原生IP VDS"]]
  ]) {
    state.filters.search = query;
    assert.deepEqual(filteredProducts().map(({ name }) => name), names, query);
  }
});
