// A catalog ID (for example, "pid=403") is not an HTTP response status.
export function mentionsBlockedFetch(evidence) {
  return /\bblocked\b|被阻断|\bHTTP(?:\/\d+(?:\.\d+)?)?\s+(?:status\s+)?(?:403|429)\b/i.test(evidence);
}

// Plan descriptions (for example, blocked SMTP ports) are not fetch diagnostics.
export function blockedFetchEvidence(product) {
  return [product.evidence, product.statusLabel, product.raw?.official?.outcome].filter(Boolean).join(" ");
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

export function isCatalogAttempt(attempt) {
  const strategy = attempt?.strategy;
  return strategy === "direct_http" || strategy === "discovered_http" || strategy === "headless_chrome";
}

export function hasBlockedCatalogFallback(product) {
  return isReaderSnapshot(product) && Array.isArray(product.raw?.attempts) &&
    product.raw.attempts.some((attempt) => isCatalogAttempt(attempt) && attempt.outcome === "blocked");
}

// Relative checkout links are meaningful only while parsing a catalog.
// Published rows need an absolute web URL that the dashboard can use.
export function parseWebOrderUrl(value, base) {
  if (typeof value !== "string" || !value.trim() ||
      (base === undefined && !/^https?:\/\//i.test(value))) return null;
  // An in-page jump is not a checkout destination on a provider catalog.
  if (base !== undefined && value.trimStart().startsWith("#")) return null;
  try {
    const url = new URL(value, base);
    // A public checkout destination must not embed credentials or disguise
    // the actual host in the userinfo portion of its URL.
    return (url.protocol === "https:" || url.protocol === "http:") && url.hostname
      && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}
