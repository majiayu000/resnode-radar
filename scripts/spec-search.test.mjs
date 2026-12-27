import assert from "node:assert/strict";
import { test } from "node:test";
import { filteredProducts } from "../filter.js";
import { normalizeProduct } from "../product.js";
import { state } from "../state.js";

test("inventory search matches displayed specifications on the same plan", () => {
  const plans = [
    { name: "Alpha", hardware: "2 cores / NVMe", bandwidth: "100Mbps", region: "East" },
    { name: "Beta", hardware: "4 cores / SSD", bandwidth: "100Mbps", region: "East" },
    { name: "Gamma", hardware: "2 cores / NVMe", bandwidth: "50Mbps", region: "West" },
    { name: "No specs", hardware: null, bandwidth: null, raw: { debug: "NVMe 100Mbps" } }
  ];
  state.products = plans.map((plan, i) => normalizeProduct({ id: String(i), status: "unknown", ...plan }, i));
  const search = (query) => {
    state.filters.search = query;
    return filteredProducts().map((p) => p.name);
  };

  assert.deepEqual(search("ｎｖｍｅ"), ["Alpha", "Gamma"]);
  assert.deepEqual(search("100MBPS"), ["Alpha", "Beta"]);
  assert.deepEqual(search("nvme 100mbps"), ["Alpha"]);
  assert.deepEqual(search("ssd 50mbps"), []);
  state.filters.region = "West";
  assert.deepEqual(search("nvme"), ["Gamma"]);
});
