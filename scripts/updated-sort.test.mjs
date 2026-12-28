import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleProducts } from "../filter.js";
import { normalizeProduct } from "../product.js";
import { state } from "../state.js";
import { formatDateTime } from "../util.js";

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
    ["later within the same millisecond is first", [
      ["a-older", "2026-01-02T00:00:00.1231Z"], ["z-newer", "2026-01-02T00:00:00.1239Z"]
    ], ["z-newer", "a-older"]],
    ["offset crossing midnight retains precision beyond milliseconds", [
      ["a-older", "2026-01-01T15:00:00.000Z"], ["z-newer", "2026-01-02T00:00:00.000000001+09:00"]
    ], ["z-newer", "a-older"]],
    ["long fractional tails are not rounded to numbers", [
      ["a-older", "2026-01-02T00:00:00.123456789012345678901Z"],
      ["z-newer", "2026-01-02T00:00:00.123456789012345678902Z"]
    ], ["z-newer", "a-older"]],
    ["equivalent fractional forms and offsets still use stable order", [
      ["b", "2026-01-02T09:00:00.1234000+0900"], ["a", "2026-01-02T00:00:00.1234Z"]
    ], ["a", "b"]],
    ["same instant uses stable order", [
      ["b", "2026-01-02T09:00:00+09:00"], ["a", "2026-01-02T00:00:00Z"]
    ], ["a", "b"]],
    ["parseable but invalid observations follow known instants", [
      ["c-local", "2026-01-01T09:30:00"], ["a-date-only", "2026-01-01"],
      ["b-impossible", "2025-02-29T00:00:00Z"], ["z-known", "2024-02-29T12:00:00Z"]
    ], ["z-known", "a-date-only", "b-impossible", "c-local"]],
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

test("inventory details do not display an invented observation instant", () => {
  for (const value of ["2026-01-01", "2026-01-01T09:30:00", "2025-02-29T00:00:00Z"]) {
    assert.equal(formatDateTime(value), "-", value);
  }
  assert.notEqual(formatDateTime("2024-02-29T12:00:00+08:00"), "-");
});
