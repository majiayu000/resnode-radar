import { state } from "./state.js";
import { text, normalizeSearch } from "./util.js";
import { numericPriceValue, priceBandFor, orderabilityRank, stableCompare } from "./product.js";

export function filterBaseProducts() {
  return state.activeCategory === "all"
    ? state.products
    : state.products.filter((product) => product._ipType.value === state.activeCategory);
}

export function matchesFilters(product) {
  const query = normalizeSearch(state.filters.search).trim();
  if (query && !query.split(/\s+/).every((part) => product._searchText.includes(part))) return false;
  if (state.filters.region !== "all" && product.region !== state.filters.region) return false;
  if (state.filters.provider !== "all" && product.provider !== state.filters.provider) return false;
  if (state.filters.ipType !== "all" && product._ipType.value !== state.filters.ipType) return false;
  if (state.filters.status !== "all" && product.status !== state.filters.status) return false;
  if (state.filters.price !== "all" && priceBandFor(product) !== state.filters.price) return false;
  return true;
}

export function filteredProducts() {
  return filterBaseProducts().filter(matchesFilters);
}

function comparePrice(a, b) {
  const left = numericPriceValue(a) ?? Infinity;
  const right = numericPriceValue(b) ?? Infinity;
  return left === right ? 0 : left - right;
}

function fetchedAtTime({ fetchedAt }) {
  const time = typeof fetchedAt === "string" ? Date.parse(fetchedAt) : NaN;
  return Number.isFinite(time) ? time : -Infinity;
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
      return left === right ? stableCompare(a, b) : right - left;
    }
    return (
      Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)) ||
      orderabilityRank(a) - orderabilityRank(b) ||
      comparePrice(a, b) ||
      stableCompare(a, b)
    );
  });
}
