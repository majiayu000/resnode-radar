import assert from "node:assert/strict";
import { test } from "node:test";
import { recurringQuote } from "../price-quote.js";

test("only a single fixed recurring charge supplies a comparable unit", () => {
  const quote = (price, value, sourceId = "catalog") => recurringQuote({ price, sourceId }, value);
  for (const [price, value, unit, months, monthly] of [
    ["USD 1,200 / Yearly", 1200, "USD", 12, 100], ["$15 CAD/季度", 15, "CAD", 3, 5],
    ["￥120 CNY/每季", 120, "CNY", 3, 40], ["€0/月", 0, "€", 1, 0],
    ["120元/半年付", 120, "元", 6, 20], ["$48 USD Semi-Annually", 48, "USD", 6, 8]
  ]) {
    const result = quote(price, value);
    assert.ok(result, price);
    assert.deepEqual([result.unit, result.months, result.monthly], [unit, months, monthly], price);
  }
  for (const [price, value] of [
    ["$2 USD", 2], ["$2 USD/one time", 2], ["from $2 USD/year", 2], ["$2 USD 起/年", 2],
    ["$2 USD/month + setup", 2], ["$2 USD/monthly transfer", 2], ["$2 USD/年", 12],
    ["$2 CNY/年", 2], ["USD 2 CAD/年", 2], ["2/month", 2], ["-2元/每月", -2],
    ["$2,01 USD/monthly", 201], ["$2 USD/monthly", null]
  ]) {
    assert.equal(quote(price, value), null, price);
  }
  for (const price of ["$12/月", "¥12/每月", "12元/每月"]) {
    assert.ok(quote(price, 12));
    assert.notEqual(quote(price, 12, "A").group, quote(price, 12, "B").group);
    assert.equal(quote(price, 12, ""), null);
  }
  assert.equal(quote("$12 USD/月", 12, "A").group, quote("USD 12/每月", 12, "B").group);
});
