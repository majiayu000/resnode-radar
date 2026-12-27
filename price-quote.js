// Match a single quoted charge, including its recurring term. Don't turn a
// starting price, a trial, a setup fee or a guessed cycle into a monthly cost.
const currencies = "USD|CAD|CNY|HKD|TWD|AUD|NZD|SGD|EUR|GBP|JPY";
const amount = "(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?";
const quotePattern = new RegExp(
  `^(?:(${currencies}|[$¥€£])\\s*)?(${amount})\\s*(${currencies}|元)?(?:\\s*\\/\\s*|\\s+)([^/]+)$`, "i"
);
const terms = [
  [1, /^(?:每月|月[缴繳付]?|monthly|month)$/i],
  [3, /^(?:每季|季度|季[缴繳付]?|quarterly|quarter)$/i],
  [6, /^(?:每半年|半年[缴繳付]?|semi[- ]?annually)$/i],
  [12, /^(?:每年|年[缴繳付]?|annual(?:ly)?|year(?:ly)?)$/i]
];
const symbolCodes = {
  "$": ["USD", "CAD", "HKD", "TWD", "AUD", "NZD", "SGD"],
  "¥": ["CNY", "JPY"], "元": ["CNY", "TWD"], "€": ["EUR"], "£": ["GBP"]
};

export function recurringQuote(product, value) {
  if (value === null || value < 0 || typeof product.price !== "string") return null;
  const match = product.price.normalize("NFKC").trim().match(quotePattern);
  if (!match || Number(match[2].replaceAll(",", "")) !== value) return null;
  const months = terms.find(([, pattern]) => pattern.test(match[4].trim()))?.[0];
  const units = [match[1], match[3]].filter(Boolean).map((unit) => unit.toUpperCase());
  if (!months || !units.length) return null;
  const codes = units.filter((unit) => !symbolCodes[unit]);
  const symbols = units.filter((unit) => symbolCodes[unit]);
  const code = codes[0];
  if (codes.some((other) => other !== code) || (code && symbols.some((s) => !symbolCodes[s].includes(code)))) return null;
  // A bare $ or ¥ (or 元) is ambiguous across vendors. Group like notation
  // within the same source catalog only; never invent an ISO currency or FX rate.
  if (!code && (!product.sourceId || new Set(symbols).size !== 1)) return null;
  const unit = code || symbols[0];
  return { group: code || `~${unit}:${product.sourceId}`, unit, months, monthly: value / months };
}
