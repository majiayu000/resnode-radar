import assert from "node:assert/strict";
import { test } from "node:test";
import { recurringQuote } from "../price-quote.js";
import { normalizeProduct } from "../product.js";
import { visibleProducts } from "../filter.js";
import { state } from "../state.js";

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

test("equal recurring invoices honor the price and recommendation tie-breakers", () => {
  const row = (id, price, priceValue, status) => normalizeProduct({ id, name: id, sourceId: "fixture", price, priceValue, status }, 0);
  const month = row("a-monthly", "USD 5.99/month", 5.99, "available");
  const quarter = row("z-quarterly", "USD 17.97/quarter", 17.97, "unavailable");
  const prev = { products: state.products, activeSort: state.activeSort };
  const ids = () => visibleProducts().map(p => p.id);
  try {
    state.activeSort = "price";
    for (const products of [[quarter, month], [month, quarter]]) {
      state.products = products;
      assert.deepEqual(ids(), ["a-monthly", "z-quarterly"]);
    }
    state.activeSort = "recommend";
    state.products = [{ ...quarter, status: "available" }, month];
    assert.deepEqual(ids(), ["a-monthly", "z-quarterly"]);
    // Exact, near-identical invoices must not be merged by a rounding tolerance.
    state.activeSort = "price";
    state.products = [
      row("higher", "USD 71.880000000000001/year", 71.88, "available"),
      month, row("lower", "USD 17.969999999999999/quarter", 17.97, "unavailable")
    ];
    assert.deepEqual(ids(), ["lower", "a-monthly", "higher"]);
  } finally { Object.assign(state, prev); }
});

test("exact decimal ordering across all recognized periods and adjacent cent prices", () => {
  const products = [];
  for (let cents = 1000; cents >= 1; cents--) {
    for (const [months, period] of [[1, "month"], [3, "quarter"], [6, "semi-annually"], [12, "year"]]) {
      const id = String(cents).padStart(4, "0") + "-" + String(months).padStart(2, "0");
      const amount = (cents * months / 100).toFixed(2);
      products.push(normalizeProduct({ id, name: id, status: months === 1 ? "available" : "unavailable",
        sourceId: "synthetic", price: "USD " + amount + "/" + period, priceValue: Number(amount) }, 0));
    }
  }
  const expected = products.map(p => p.id).sort();
  const prev = { activeSort: state.activeSort, products: state.products };
  try {
    state.activeSort = "price";
    for (const input of [products, [...products].reverse()]) {
      state.products = input;
      assert.deepEqual(visibleProducts().map(p => p.id), expected);
    }
  } finally { Object.assign(state, prev); }
});

test("exact quote parsing is bounded and handles only recognized decimal notation", () => {
  const quote = (price, value) => recurringQuote({ price, sourceId: "fixture" }, value);
  const row = (id, price, priceValue) => normalizeProduct({ id, name: id, sourceId: "fixture",
    status: "available", price, priceValue }, 0);
  for (const [price, value] of [
    ["USD .50/month", 0.5], ["USD 5e-1/month", 0.5], ["USD 5./month", 5],
    ["USD +5/month", 5], ["USD " + "9".repeat(3000) + "/month", Infinity],
    ["USD " + "0".repeat(100000) + "1/month", 1],
    ["USD 0." + "0".repeat(100000) + "1/month", 0],
    ["USD " + " ".repeat(100000) + "1/month", 1],
    ["USD 0." + "⑩".repeat(300) + "/month", Number("0." + "10".repeat(300))]
  ]) assert.equal(quote(price, value), null);

  const atLimit = "USD " + "0".repeat(501) + "1/month";
  const oversized = "USD " + "0".repeat(502) + "1/month";
  assert.equal(atLimit.length, 512);
  assert.ok(quote(atLimit, 1));
  assert.equal(oversized.length, 513);
  assert.equal(quote(oversized, 1), null);

  const prev = { activeSort: state.activeSort, products: state.products };
  try {
    state.activeSort = "price";
    const retained = row("long", oversized, 1);
    assert.equal(retained.price, oversized);
    assert.equal(retained._recurringQuote, null);
    state.products = [row("unpriced", null, null), retained, row("fixed", "USD 2/month", 2)];
    assert.deepEqual(visibleProducts().map(p => p.id), ["fixed", "long", "unpriced"]);

    state.products = [
      row("a-quarter", "USD 01,234.5000/quarter", 1234.5),
      row("z-month", "ＵＳＤ ４１１．５０/month", 411.5)
    ];
    assert.ok(state.products.every(p => p._recurringQuote));
    assert.deepEqual(visibleProducts().map(p => p.id), ["a-quarter", "z-month"]);

    state.products = [
      row("z-zero", "USD 000.000/month", 0),
      row("a-tiny", "USD 0." + "0".repeat(400) + "1/month", 0),
      row("a-quarter", "USD 1." + "0".repeat(400) + "1/quarter", 1),
      row("z-month", "USD 0.3333333333333333333333/month", Number("0.3333333333333333333333"))
    ];
    assert.deepEqual(visibleProducts().map(p => p.id), ["z-zero", "a-tiny", "z-month", "a-quarter"]);
  } finally { Object.assign(state, prev); }
});

test("a trailing currency symbol sorts like the same catalog's prefix notation", () => {
  const quote = (price, value, sourceId = "fixture") => recurringQuote({ price, sourceId }, value);
  for (const unit of ["€", "£", "$", "¥"]) {
    assert.deepEqual(quote("60 " + unit + "/year", 60), quote(unit + "60/year", 60));
    assert.ok(quote("60 " + unit + "/year", 60));
    assert.notEqual(quote("60 " + unit + "/year", 60).group, quote(unit + "60/year", 60, "other").group);
    assert.equal(quote("60 " + unit + "/year", 60, ""), null);
  }
  for (const price of ["€60€/year", "€60£/year", "USD 60 €/year", "60 €/year + fee"]) {
    assert.equal(quote(price, 60), null);
  }
  const previous = { activeSort: state.activeSort, products: state.products };
  try {
    state.activeSort = "price";
    state.products = [["higher", "€20/month", 20], ["lower", "60 €/year", 60]].map(
      ([id, price, priceValue], index) => normalizeProduct({ id, name: id, sourceId: "fixture", price, priceValue }, index));
    assert.deepEqual(visibleProducts().map(({ id }) => id), ["lower", "higher"]);
  } finally { Object.assign(state, previous); }
});

test("explicit multi-year and semiannual invoices sort by monthly cost", () => {
  const rows = [
    ["monthly", "USD 10/month", 10, 1],
    ["six", "USD 30/Semi-Annual", 30, 6],
    ["two", "USD 96/Biennially", 96, 24],
    ["three", "USD 108/Triennially", 108, 36]
  ];
  const previous = { products: state.products, activeSort: state.activeSort };
  try {
    state.activeSort = "price";
    for (const input of [rows, rows.toReversed()]) {
      state.products = input.map(([id, price, priceValue], index) =>
        normalizeProduct({ id, name: id, sourceId: "fixture", price, priceValue }, index));
      assert.deepEqual(visibleProducts().map(({ id }) => id), ["three", "two", "six", "monthly"]);
      assert.deepEqual(state.products.map((row) => row._recurringQuote?.months), input.map((row) => row[3]));
    }
  } finally { Object.assign(state, previous); }

  const quote = (price) => recurringQuote({ price, sourceId: "fixture" }, 120);
  for (const [cycle, months] of [["biennial", 24], ["TRIENNIAL", 36], ["semiannual", 6]]) {
    assert.equal(quote("USD 120/" + cycle)?.months, months);
  }
  for (const price of ["USD 120/biannual", "USD 120/triannual", "from USD 120/biennially",
    "USD 120/triennially + setup", "USD 120/biennial trial"]) {
    assert.equal(quote(price), null);
  }
});
