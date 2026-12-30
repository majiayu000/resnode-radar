import { parseWebOrderUrl } from "../evidence.js";
import { isObservationTime } from "./observation-time.mjs";
import { isOfficialAaitrStock, statusFromSnapshotStock } from "./aaitr-snapshot-stock.mjs";

const validStatuses = new Set(["available", "unavailable", "unknown", "blocked", "error"]);
const validEvidenceLevels = new Set(["error", "unavailable", "stock-count", "snapshot", "blocked", "official-stock", "official-order", "unverified"]);

export function validateSnapshot(payload, configured) {
  const errors = [];
  const fail = (message) => errors.push(message);

  if (payload.schemaVersion !== 1) fail("schemaVersion must be 1");
  if (!isObservationTime(payload.generatedAt)) fail("generatedAt must be an ISO timestamp with a timezone");
  if (!Array.isArray(payload.products)) fail("products must be an array");
  if (!payload.products?.length) fail("products must not be empty");

  // The dashboard reads these counters directly from the published snapshot.
  const expectedSummary = { total: 0, ...Object.fromEntries([...validStatuses].map((status) => [status, 0])) };
  const representedSources = new Set();
  const productIds = new Set();
  for (const product of Array.isArray(payload.products) ? payload.products : []) {
    if (typeof product.id !== "string" || !product.id.trim()) fail("product id must be a nonempty string");
    else if (productIds.has(product.id)) fail(`duplicate product id: ${product.id}`);
    else productIds.add(product.id);
    if (typeof product.sourceId === "string" && product.sourceId.trim()) representedSources.add(product.sourceId);
    else fail(`product ${product.id ?? "<unknown>"} must have a nonempty string sourceId`);
    expectedSummary.total++;
    if (validStatuses.has(product.status)) expectedSummary[product.status]++;
    if (!isObservationTime(product.fetchedAt)) fail(`product ${product.id ?? "<unknown>"} fetchedAt must be an ISO timestamp with a timezone`);
    for (const field of ["sourceId", "provider", "category", "adapter", "status", "statusLabel", "evidence"]) {
      if (product[field] === undefined || product[field] === null || product[field] === "") fail(`product ${product.id ?? "<unknown>"} missing ${field}`);
    }
    if (!validStatuses.has(product.status)) fail(`product ${product.id} has invalid status ${product.status}`);
    // A checkout URL can establish orderability, but it cannot turn a missing
    // or malformed quantity into precise inventory evidence.
    if (product.stockCount != null && !(Number.isSafeInteger(product.stockCount) && product.stockCount >= 0)) {
      fail(`product ${product.id} stockCount must be a nonnegative safe integer when supplied`);
    }
    if (product.evidenceLevel?.value === "stock-count" && !(Number.isSafeInteger(product.stockCount) && product.stockCount > 0)) {
      fail(`product ${product.id} stock-count evidence requires a positive integer stockCount`);
    }
    if (product.status === "available" && product.stockCount === 0) {
      fail(`available product ${product.id} contradicts zero stockCount`);
    }
    const noObservedSource = product.status === "error" && product.evidenceLevel?.value === "error" && product.sourceUrl === null;
    if (!noObservedSource && !parseWebOrderUrl(product.sourceUrl)) fail(`product ${product.id} sourceUrl must be an absolute HTTP(S) URL`);
    if (product.orderUrl != null && !parseWebOrderUrl(product.orderUrl)) {
      fail(`product ${product.id} orderUrl must be an absolute HTTP(S) URL when supplied`);
    }
    const positiveReaderHeading = product.adapter === "aaitr_store" && product.raw?.strategy === "reader_snapshot"
      && product.evidenceLevel?.value === "snapshot" && product.stockCount == null
      && product.raw.sourcePageUrl === product.sourceUrl && statusFromSnapshotStock(product.raw.stockLabel) === "available";
    const positiveOfficialLabel = product.evidenceLevel?.value === "official-stock" && isOfficialAaitrStock(product);
    if (product.evidenceLevel?.value === "official-stock" && !positiveOfficialLabel) {
      fail(`product ${product.id} official-stock requires an observed first-party plan label without a count or checkout URL`);
    }
    if (product.status === "available" && !product.orderUrl && !(Number.isSafeInteger(product.stockCount) && product.stockCount > 0) && !positiveReaderHeading && !positiveOfficialLabel) {
      fail(`available product ${product.id} must include orderUrl or a positive integer stockCount or a labeled positive AaITR observation`);
    }
    if (!product.evidenceLevel || typeof product.evidenceLevel !== "object") fail(`product ${product.id} missing evidenceLevel`);
    if (product.evidenceLevel && !validEvidenceLevels.has(product.evidenceLevel.value)) {
      fail(`product ${product.id} has invalid evidenceLevel ${product.evidenceLevel.value}`);
    }
    if (!product.evidenceLevel?.label) fail(`product ${product.id} missing evidenceLevel.label`);
    if (!product.evidenceLevel?.className) fail(`product ${product.id} missing evidenceLevel.className`);
    if (!Array.isArray(product.riskTags)) fail(`product ${product.id} riskTags must be an array`);
    if (Array.isArray(product.riskTags) && product.riskTags.length === 0) fail(`product ${product.id} riskTags must not be empty`);
    for (const tag of product.riskTags ?? []) {
      if (!tag?.value || !tag?.label || !tag?.severity) fail(`product ${product.id} has invalid risk tag`);
    }
    if (product.status !== "available" && product.status !== "unavailable" && !product.error && !product.evidence) {
      fail(`non-available product ${product.id} must include evidence or error`);
    }
  }

  if (payload.sourceCount !== representedSources.size) {
    fail(`sourceCount must be ${representedSources.size} to match distinct sources in product records`);
  }

  // CI and scheduled publication have the canonical config available. A missing
  // source must leave a blocked/error record rather than disappearing, even if
  // the snapshot's own counters have been adjusted to match the remaining rows.
  if (configured !== undefined) {
    const expected = new Map();
    if (!Array.isArray(configured)) fail("monitor/sources.json must contain an array");
    for (const source of Array.isArray(configured) ? configured : []) {
      if (typeof source?.id !== "string" || !source.id.trim()) fail("configured source must have a nonempty string id");
      else if (expected.has(source.id)) fail(`duplicate configured source id: ${source.id}`);
      else expected.set(source.id, source);
    }
    for (const row of Array.isArray(payload.products) ? payload.products : []) {
      const source = expected.get(row?.sourceId);
      if (!source) continue;
      // These fields come from configuration on every adapter, including failed
      // observations. The observed source URL can legitimately differ for Reader.
      for (const field of ["provider", "category", "adapter"]) {
        if (Object.hasOwn(source, field) && row[field] !== source[field]) {
          fail(`product ${row.id} ${field} does not match configured source: ${source.id}`);
        }
      }
    }
    for (const id of expected.keys()) {
      if (!representedSources.has(id)) fail(`missing records for configured source: ${id}`);
    }
    for (const id of representedSources) {
      if (!expected.has(id)) fail(`records for unconfigured source: ${id}`);
    }
  }

  if (!payload.summary || typeof payload.summary !== "object" || Array.isArray(payload.summary)) {
    fail("summary must be an object");
  } else {
    for (const [field, expected] of Object.entries(expectedSummary)) {
      if (payload.summary[field] !== expected) fail(`summary.${field} must be ${expected} to match product records`);
    }
  }

  return errors;
}
