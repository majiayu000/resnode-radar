import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "node-html-parser";
import { whmcsCheckout } from "./adapters/whmcs-checkout.mjs";

const base = "https://fixture.invalid/store";
const link = (pid, attrs = "") => '<a ' + attrs + ' href="/cart.php?a=add&amp;pid=' + pid + '">Order</a>';
const checkout = (html) => whmcsCheckout(parse(html), base, "fixture", 0);

test("inert checkout keeps the plan identity but supplies no order evidence", () => {
  for (const html of [link(12, "inert"), "<div inert><span>" + link(12) + "</span></div>",
    '<section inert="false">' + link(12) + "</section>"]) {
    assert.deepEqual(checkout(html), { id: "fixture-pid-12", pid: "12", orderUrl: null, orderText: null });
  }
});

test("an enabled checkout outside the inert section still supplies order evidence", () => {
  const html = "<div inert>" + link(12) + "</div>" + link(13);
  assert.deepEqual(checkout(html), { id: "fixture-pid-13", pid: "13",
    orderUrl: "https://fixture.invalid/cart.php?a=add&pid=13", orderText: "Order" });
});
