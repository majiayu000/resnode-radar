import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleProducts } from "../filter.js";
import { normalizeProduct } from "../product.js";
import { state } from "../state.js";

test("recently updated inventory is ordered by instant", async (t) => {
  const before = { products: state.products, activeSort: state.activeSort };
  t.after(() => Object.assign(state, before));
  state.activeSort = "updated";

  for (const [name, rows, expected] of [
    ["offset crosses midnight", [
      ["older", "2026-01-02T08:30:00+09:00"], ["newer", "2026-01-02T00:00:00Z"]
    ], ["newer", "older"]],
    ["fractional second follows whole second", [
      ["whole", "2026-01-02T00:00:00Z"], ["fraction", "2026-01-02T00:00:00.500Z"]
    ], ["fraction", "whole"]],
    ["same instant uses stable order", [
      ["b", "2026-01-02T09:00:00+09:00"], ["a", "2026-01-02T00:00:00Z"]
    ], ["a", "b"]],
    ["missing and malformed times follow all known times", [
      ["z-invalid", "not recorded"], ["c-missing", null], ["known", "1969-12-31T23:59:59Z"], ["a-blank", ""]
    ], ["known", "a-blank", "c-missing", "z-invalid"]]
  ]) {
    await t.test(name, () => {
      state.products = rows.map(([id, fetchedAt], i) => normalizeProduct({ id, fetchedAt }, i));
      assert.deepEqual(visibleProducts().map(({ id }) => id), expected);
    });
  }
});
