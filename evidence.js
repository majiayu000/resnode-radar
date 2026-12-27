// A catalog ID (for example, "pid=403") is not an HTTP response status.
export function mentionsBlockedFetch(evidence) {
  return /\bblocked\b|被阻断|\bHTTP(?:\/\d+(?:\.\d+)?)?\s+(?:status\s+)?(?:403|429)\b/i.test(evidence);
}

// Inventory provenance comes from the parser, not a plan's backup features.
export function isReaderSnapshot(product) {
  const strategy = product.raw?.strategy;
  if (strategy != null) return strategy === "reader_snapshot";
  return /^AaITR reader_snapshot parsed\b/.test(product.evidence ?? "");
}

// Product descriptions and hardware specs (for example, "error-correcting
// memory") are not monitor diagnostics. Older unknown rows may lack a
// structured failure status but still carry the diagnostic in evidence.
export function hasFetchError(product) {
  return product.status === "error" ||
    ((product.status == null || product.status === "unknown") &&
      /\berror\b|抓取失败|fetch failed|timeout/i.test(product.evidence ?? ""));
}
