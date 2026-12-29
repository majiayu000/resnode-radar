import { state } from "./state.js";
import { isObservationTime } from "./scripts/observation-time.mjs";
import { text, normalizeSearch } from "./util.js";
import { numericPriceValue, priceBandFor, orderabilityRank, stableCompare } from "./product.js";

export function filterBaseProducts() {
  return state.activeCategory === "all"
    ? state.products
    : state.products.filter((product) => product._ipType.value === state.activeCategory);
}

const facetLabel = (value) => typeof value === "string" ? value.trim() : "";

export const facetValue = {
  region: (product) => facetLabel(product.region),
  provider: (product) => facetLabel(product.provider),
  ipType: (product) => product._ipType.value,
  status: (product) => product.status,
  price: priceBandFor
};

// A dropdown counts the result of replacing its own selection while keeping
// the search and every other active filter.
export function filteredProducts(except = null) {
  const query = normalizeSearch(state.filters.search).trim();
  const words = query ? query.split(/\s+/) : [];
  const active = Object.entries(facetValue).filter(([key]) => key !== except && state.filters[key] !== "");
  return filterBaseProducts().filter((product) =>
    words.every((word) => product._searchText.includes(word)) &&
    active.every(([key, value]) => value(product) === state.filters[key]));
}

function comparePrice(a, b) {
  const left = a._recurringQuote;
  const right = b._recurringQuote;
  if (left && right) {
    if (left.group !== right.group) return left.group < right.group ? -1 : 1;
    // Compare the original decimal invoices without rounding either quotient.
    const delta = BigInt(left.numerator) * BigInt(right.denominator)
      - BigInt(right.numerator) * BigInt(left.denominator);
    return delta < 0n ? -1 : delta > 0n ? 1 : 0;
  }
  if (left || right) return left ? -1 : 1;
  // Non-recurring/ambiguous quotes follow comparable prices but precede
  // unpriced rows. Don't order unrelated units by the size of their numeral.
  return Number(numericPriceValue(a) === null) - Number(numericPriceValue(b) === null);
}

function fetchedAtTime({ fetchedAt }) {
  return isObservationTime(fetchedAt) ? Date.parse(fetchedAt) : -Infinity;
}

// Date.parse supplies the whole milliseconds and timezone offset. Only when
// those tie, compare the remaining fractional digits without rounding.
function subMillisecondDigits(value) {
  const fraction = value.match(/\.(\d+)(?:z|[+-]\d{2}:?\d{2})$/i)?.[1] ?? "";
  return fraction.slice(3).replace(/0+$/, "");
}

export function visibleProducts() {
  const list = filteredProducts();
  return [...list].sort((a, b) => {
    if (state.activeSort === "region") {
      return text(a.region, "").localeCompare(text(b.region, ""), "zh-CN") || stableCompare(a, b);
    }
    if (state.activeSort === "price") {
      return comparePrice(a, b) || orderabilityRank(a) - orderabilityRank(b) || stableCompare(a, b);
    }
    if (state.activeSort === "stock") {
      return orderabilityRank(a) - orderabilityRank(b) || (b.stockCount ?? -1) - (a.stockCount ?? -1) || stableCompare(a, b);
    }
    if (state.activeSort === "updated") {
      const left = fetchedAtTime(a);
      const right = fetchedAtTime(b);
      if (left !== right) return right - left;
      if (Number.isFinite(left) && a.fetchedAt !== b.fetchedAt) {
        const aTail = subMillisecondDigits(a.fetchedAt);
        const bTail = subMillisecondDigits(b.fetchedAt);
        if (aTail !== bTail) return aTail > bTail ? -1 : 1;
      }
      return stableCompare(a, b);
    }
    return (
      Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)) ||
      orderabilityRank(a) - orderabilityRank(b) ||
      comparePrice(a, b) ||
      stableCompare(a, b)
    );
  });
}
