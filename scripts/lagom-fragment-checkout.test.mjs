import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLagomProductList } from "./adapters/lagom-product-list.mjs";

const url = "https://fixture.invalid/store/region?language=english";
const source = { id: "demo", provider: "Demo", url };
const link = (href) => `<a href="${href}">Order details</a>`;
const checkout = "?a=add&amp;pid=42#confirm";
const target = "https://fixture.invalid/store/region?a=add&pid=42#confirm";

for (const [name, links, stock, expected, orderUrl, id] of [
  ["details anchor", link("#details"), "", "unknown", null, "demo-plan"],
  ["spaced anchor", link("  #terms"), "", "unknown", null, "demo-plan"],
  ["anchor before checkout", link("#details") + link(checkout), "", "available", target, "demo:pid:42"],
  ["positive stock", link("#specs"), "3 可用", "available", null, "demo-plan"],
  ["query checkout", link(checkout), "", "available", target, "demo:pid:42"],
  ["relative checkout", link("/store/region/plan#confirm"), "", "available", "https://fixture.invalid/store/region/plan#confirm", "demo:store:plan"]
]) {
  test("Lagom order evidence: " + name, () => {
    const html = `<div class="product"><h4>Plan</h4><div class="price">$8 USD</div><p>${stock}</p>${links}</div>`;
    const [row] = parseLagomProductList(source, { html, finalUrl: url }, "2026-01-01T00:00:00Z", {
      cleanText: (value) => String(value ?? "").trim(),
      nodeLines: (node) => node.structuredText.split("\n").map((line) => line.trim()).filter(Boolean),
      parsePriceValue: () => 8
    });
    assert.deepEqual([row.status, row.orderUrl, row.id, row.stockCount], [expected, orderUrl, id, stock ? 3 : null]);
  });
}
