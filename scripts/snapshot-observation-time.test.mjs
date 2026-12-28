import assert from "node:assert/strict";
import { test } from "node:test";
import { validateSnapshot } from "./snapshot-validation.mjs";

const valid = "2024-03-01T12:00:00Z";
const row = {
  id: "entry", sourceId: "sample", provider: "Fixture", category: "demo", adapter: "fixture",
  sourceUrl: "https://example.invalid/", fetchedAt: valid, status: "unknown", statusLabel: "unknown",
  evidence: "fixture observation", evidenceLevel: { value: "unverified", label: "Unknown", className: "is-unknown" },
  riskTags: [{ value: "unknown-status", label: "Unknown", severity: "medium" }]
};

for (const field of ["generatedAt", "fetchedAt"]) {
  test(field + " must identify a real instant with an explicit timezone", () => {
    for (const [value, ok] of [
      [valid, true], ["2026-01-02T00:00:00.500Z", true], ["2026-01-02T08:30:00+09:00", true],
      ["2024-02-29T23:59:59.125-05:00", true], ["1969-12-31T23:59:59Z", true],
      [2024, false], [true, false], ["not recorded", false], ["2024-03-01", false],
      ["2024-03-01T12:00:00", false], ["2024-02-30T12:00:00Z", false],
      ["2023-02-29T23:59:59-05:00", false], ["2024-03-01T42:00:00Z", false]
    ]) {
      const payload = {
        schemaVersion: 1, generatedAt: field === "generatedAt" ? value : valid, sourceCount: 1,
        summary: { total: 1, available: 0, unavailable: 0, unknown: 1, blocked: 0, error: 0 },
        products: [{ ...row, fetchedAt: field === "fetchedAt" ? value : valid }]
      };
      const errors = validateSnapshot(payload, [{ id: row.sourceId }]);
      if (ok) assert.deepEqual(errors, [], JSON.stringify(value));
      else assert.ok(errors.some((message) => message.includes(field)), JSON.stringify(value));
    }
  });
}
