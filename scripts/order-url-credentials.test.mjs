import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWebOrderUrl } from "../evidence.js";
import { hasAvailabilityBasis } from "../product.js";
import { validateSnapshot } from "./snapshot-validation.mjs";

const catalog = "https://catalog.example.invalid/store/";
const checkout = "https://catalog.example.invalid/cart.php?a=add&pid=403";
const blocked = [
  "https://catalog.example.invalid@other.example.invalid/cart.php?a=add",
  "https://fixture-user:fixture-password@catalog.example.invalid/cart.php",
  "http://fixture-user@catalog.example.invalid/cart.php",
  "https://:fixture-password@catalog.example.invalid/cart.php",
  "https://%66ixture-user@catalog.example.invalid/cart.php"
];

test("checkout parsing rejects HTTP(S) userinfo instead of advertising an ambiguous destination", () => {
  for (const url of blocked) assert.equal(parseWebOrderUrl(url), null, url);
});

test("catalog-relative checkout parsing rejects explicit or inherited userinfo", () => {
  assert.equal(parseWebOrderUrl("//fixture-user@other.example.invalid/cart.php", catalog), null);
  assert.equal(parseWebOrderUrl("cart.php?a=add", "https://fixture-user@catalog.example.invalid/store/"), null);
});

test("ordinary absolute and catalog-relative checkout paths still resolve", () => {
  assert.equal(parseWebOrderUrl(checkout)?.href, checkout);
  assert.equal(parseWebOrderUrl("http://catalog.example.invalid/cart.php")?.href, "http://catalog.example.invalid/cart.php");
  assert.equal(parseWebOrderUrl("../cart.php?a=add&pid=403", catalog)?.href, checkout);
  assert.equal(parseWebOrderUrl("//other.example.invalid/cart.php", catalog)?.href, "https://other.example.invalid/cart.php");
  assert.equal(parseWebOrderUrl("https://catalog.example.invalid/cart.php?item=fixture%40example.invalid")?.hostname, "catalog.example.invalid");
});

const observation = "2026-01-01T12:00:00Z";
const product = {
  id: "test-available", sourceId: "test", provider: "Fixture", category: "home",
  adapter: "fixture", sourceUrl: catalog, fetchedAt: observation, stockCount: null,
  status: "available", statusLabel: "available", evidence: "fixture order entry",
  orderUrl: checkout, riskTags: [{ value: "order-only", label: "order only", severity: "medium" }],
  evidenceLevel: { value: "official-order", label: "order entry", className: "is-official" }
};
const snapshot = (row) => ({
  schemaVersion: 1, generatedAt: observation, sourceCount: 1, products: [row],
  summary: { total: 1, available: 1, unavailable: 0, unknown: 0, blocked: 0, error: 0 }
});

test("a userinfo URL cannot establish orderability", () => {
  assert.equal(hasAvailabilityBasis(product), true);
  for (const orderUrl of blocked) assert.equal(hasAvailabilityBasis({ ...product, orderUrl }), false, orderUrl);
});

test("snapshot publication rejects userinfo checkout URLs even if the stock quantity is known", () => {
  assert.deepEqual(validateSnapshot(snapshot(product)), []);
  for (const orderUrl of blocked) {
    const row = { ...product, stockCount: 2, orderUrl };
    assert.ok(validateSnapshot(snapshot(row)).some((message) => message.includes("orderUrl")), orderUrl);
  }
});
