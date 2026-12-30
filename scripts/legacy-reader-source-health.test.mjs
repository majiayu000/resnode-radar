import assert from "node:assert/strict";
import { test } from "node:test";
import { hasBlockedCatalogFallback } from "../evidence.js";

const evidence = "AaITR reader_snapshot parsed https://example.invalid/catalog; see attempts";
const blocked = (strategy) => ({ strategy, outcome: "blocked" });
const row = (raw, diagnostic = evidence) => ({ evidence: diagnostic, raw });

for (const strategy of ["direct_http", "discovered_http", "headless_chrome"]) {
  test("legacy Reader diagnosis retains recorded " + strategy + " block", () => {
    const attempts = [blocked(strategy)];
    assert.equal(hasBlockedCatalogFallback(row({ attempts })), true);
    assert.equal(hasBlockedCatalogFallback(row({ strategy: null, attempts })), true);
    assert.equal(hasBlockedCatalogFallback(row({ strategy: "reader_snapshot", attempts }, "")), true);
  });
}

test("require both Reader provenance and a blocked official catalog attempt", () => {
  const attempts = [blocked("direct_http")];
  for (const source of [
    row(), row({}), row({ attempts: {} }), row({ attempts: [] }),
    row({ attempts: [null, blocked("discovery"), blocked("reader_snapshot")] }),
    row({ attempts: [{ strategy: "direct_http", outcome: "parse_error" }] }),
    row({ attempts }, "Weekly snapshots included"),
    row({ strategy: "direct_http", attempts }), row({ strategy: "", attempts })
  ]) assert.equal(hasBlockedCatalogFallback(source), false);
});
