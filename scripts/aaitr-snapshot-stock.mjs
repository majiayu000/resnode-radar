// Keep direct cards, Reader headings and publication validation on the same
// vocabulary. A negated phrase must never be reduced to its "in stock" suffix.
const negative = /\b(?:Sold Out|Out of Stock|(?:Currently )?Not (?:Currently |Yet )?(?:Back )?in Stock(?: Yet)?|No Longer in Stock)\b|已售罄|售罄|缺[货貨]|[无無][货貨]|[没沒]有[货貨]/i;
const positive = /\b(?:Limited Stock|Plenty in Stock|In Stock)\b|库存充足|库存不足|有[货貨]/i;
const labels = negative.source + "|" + positive.source;
const heading = new RegExp("^(.+?)\\s+(" + labels + ")\\s*$", "i");
const stockWords = new RegExp(labels, "gi");

export function stockLabelFromText(text) {
  // Explicit unavailability takes precedence even if a card still has a
  // checkout link or also mentions availability elsewhere.
  return text.match(negative)?.[0] ?? text.match(positive)?.[0] ?? "";
}

export function stripStockLabels(text) {
  return text.replace(stockWords, "");
}

export function matchSnapshotHeading(text) {
  // A restock notification prompt is a control, not a plan reporting stock.
  if (/^(?:(?:notify|alert|e-?mail)\s+me|let\s+me\s+know|get\s+notified)\s+(?:when|once)\b/i.test(text.trimStart())) return null;
  return text.match(heading);
}

// Reader headings report qualitative stock, not a checkout URL or count.
export function statusFromSnapshotStock(label) {
  if (typeof label !== "string" || !label) return "unknown";
  if (label.match(negative)?.[0] === label) return "unavailable";
  if (label.match(positive)?.[0] === label) return "available";
  return "unknown";
}

export function isOfficialAaitrStock(product) {
  return product.adapter === "aaitr_store" && product.status === "available" &&
    product.stockCount == null && !product.orderUrl &&
    ["direct_http", "discovered_http", "headless_chrome"].includes(product.raw?.strategy) &&
    product.raw.stockBasis === "plan_label" && statusFromSnapshotStock(product.raw.stockLabel) === "available";
}
