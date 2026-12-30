// Match a single quoted charge, including its recurring term. Don't turn a
// starting price, a trial, a setup fee or a guessed cycle into a monthly cost.
export const currencies = "USD|CAD|CNY|HKD|TWD|AUD|NZD|SGD|EUR|GBP|JPY";
const amount = "(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?";
const quotePattern = new RegExp(
  `^(?:(${currencies}|[$¥€£])\\s*)?(${amount})\\s*(${currencies}|[元$¥€£])?(?:\\s*\\/\\s*|\\s+)([^/]+)$`, "i"
);
const terms = [
  [1, /^(?:每月|月[缴繳付]?|monthly|month)$/i],
  [3, /^(?:每季|季度|季[缴繳付]?|quarterly|quarter)$/i],
  [6, /^(?:每半年|半年[缴繳付]?|semi[- ]?annual(?:ly)?)$/i],
  [12, /^(?:每年|年[缴繳付]?|annual(?:ly)?|year(?:ly)?)$/i],
  [24, /^biennial(?:ly)?$/i],
  [36, /^triennial(?:ly)?$/i]
];
const symbolCodes = {
  "$": ["USD", "CAD", "HKD", "TWD", "AUD", "NZD", "SGD"],
  "¥": ["CNY", "JPY"], "元": ["CNY", "TWD"], "€": ["EUR"], "£": ["GBP"]
};

// A fixed invoice is short human-readable text. Leave oversized or malformed
// input unconverted; bound both regex work and exact decimal arithmetic.
const maxQuoteLength = 512;

export function recurringQuote(product, value) {
  if (!Number.isFinite(value) || value < 0 || typeof product.price !== "string" ||
      product.price.length > maxQuoteLength) return null;
  const normalized = product.price.normalize("NFKC").trim();
  if (normalized.length > maxQuoteLength) return null;
  const match = normalized.match(quotePattern);
  if (!match) return null;
  const decimal = match[2].replaceAll(",", "");
  if (Number(decimal) !== value) return null;
  const months = terms.find(([, pattern]) => pattern.test(match[4].trim()))?.[0];
  const units = [match[1], match[3]].filter(Boolean).map((unit) => unit.toUpperCase());
  if (!months || !units.length) return null;
  const codes = units.filter((unit) => !symbolCodes[unit]);
  const symbols = units.filter((unit) => symbolCodes[unit]);
  const code = codes[0];
  if (codes.some((other) => other !== code) || (code && symbols.some((s) => !symbolCodes[s].includes(code)))) return null;
  // A bare $ or ¥ (or 元) is ambiguous across vendors. Group like notation
  // within the same source catalog only; never invent an ISO currency or FX rate.
  if (!code && (!product.sourceId || symbols.length !== 1)) return null;
  const unit = code || symbols[0];
  const [whole, fraction = ""] = decimal.split(".");
  // Keep an exact monthly ratio for sorting and the display value for Intl.
  const digits = fraction.replace(/0+$/, "");
  return { group: code || `~${unit}:${product.sourceId}`, unit, months, monthly: value / months,
    numerator: whole + digits, denominator: String(months) + "0".repeat(digits.length) };
}
