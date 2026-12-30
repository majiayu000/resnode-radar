import assert from "node:assert/strict";
import { test } from "node:test";
import { parseZlidcProductWrap } from "./adapters/zlidc-product-wrap.mjs";

const source = {
  id: "zlidc-fixture",
  provider: "Fixture",
  category: "home",
  adapter: "zlidc_product_wrap",
  url: "https://example.invalid/cart.php",
  routeHint: "Fallback route"
};

const helpers = {
  cleanText: (value) => String(value ?? "").replace(/\s+/g, " ").replace(/\u00a0/g, " ").trim(),
  parsePriceValue: () => null,
  manualConfirmationPattern: /preorder/i,
};

for (const [suffix, description] of [
  [":", "plain ASCII colon"],
  ["：", "plain full-width colon"],
  [" : ", "spaced ASCII colon"],
  [" ： ", "spaced full-width colon"],
  ["&nbsp;:", "nonbreaking space before colon"],
]) {
  test("ZLIDC feature labels preserve plan specifications with " + description, () => {
    const html = `<div class="product-wrap-box">
      <h3 class="product-wrap-title">Fixture Plan</h3>
      <ul>
        <li><strong>Configuration(Only Linux)${suffix}</strong>4 GB RAM</li>
        <li><strong>Bandwidth${suffix}</strong>100 Mbps</li>
        <li><strong>IP Address ISP${suffix}</strong>Fixture ISP</li>
      </ul>
    </div>`;
    const [row] = parseZlidcProductWrap(source, { html }, "2026-01-01T00:00:00Z", helpers);
    assert.deepEqual(row.raw.features, {
      "Configuration(Only Linux)": "4 GB RAM",
      Bandwidth: "100 Mbps",
      "IP Address ISP": "Fixture ISP",
    });
    assert.equal(row.hardware, "4 GB RAM");
    assert.equal(row.bandwidth, "100 Mbps");
    assert.equal(row.route, "Fixture ISP");
    assert.equal(row.status, "unknown");
    assert.equal(row.orderUrl, null);
  });
}
