import { isOfficialAaitrStock, statusFromSnapshotStock } from "./scripts/aaitr-snapshot-stock.mjs";
import { recurringQuote } from "./price-quote.js";
import { text, normalizeSearch } from "./util.js";
import { blockedFetchEvidence, hasFetchError, isReaderSnapshot, mentionsBlockedFetch, parseWebOrderUrl } from "./evidence.js";

export const statusLabels = {
  available: "可订购",
  unavailable: "不可订购",
  unknown: "未知",
  blocked: "被阻断",
  error: "抓取失败"
};

export const categoryNames = {
  all: "全部产品",
  home: "真家宽",
  residential: "住宅IP",
  native: "原生IP",
  "dual-isp": "双ISP",
  pending: "待核验"
};

export const ipTypeCategories = [
  { value: "home", label: "真家宽", dot: "#0ba678", desc: "真实家庭宽带" },
  { value: "residential", label: "住宅IP", dot: "#4f46e5", desc: "住宅 ISP" },
  { value: "native", label: "原生IP", dot: "#2563eb", desc: "原生 IP" },
  { value: "dual-isp", label: "双ISP", dot: "#7c3aed", desc: "双 ISP" },
  { value: "pending", label: "待核验", dot: "#8b94a3", desc: "待核验" }
];

export const ipTypeOrder = ["home", "dual-isp", "residential", "native", "pending"];

export const priceBands = [
  { value: "under-5", label: "≤ 5", test: (price) => Number.isFinite(price) && price <= 5 },
  { value: "5-10", label: "5-10", test: (price) => Number.isFinite(price) && price > 5 && price <= 10 },
  { value: "10-20", label: "10-20", test: (price) => Number.isFinite(price) && price > 10 && price <= 20 },
  { value: "20-50", label: "20-50", test: (price) => Number.isFinite(price) && price > 20 && price <= 50 },
  { value: "50-plus", label: "> 50", test: (price) => Number.isFinite(price) && price > 50 },
  { value: "unknown", label: "未标价", test: (price) => !Number.isFinite(price) }
];

export function statusClass(status) {
  return `is-${statusLabels[status] ? status : "unknown"}`;
}

export function statusRank(status) {
  if (status === "available") return 1;
  if (status === "unavailable") return 2;
  if (status === "unknown") return 3;
  if (status === "blocked") return 4;
  return 5;
}

export function searchableText(product) {
  return normalizeSearch([product.provider, product.name, product.region, product.route, product.hardware, product.bandwidth, product.note, product.evidence].filter(Boolean).join(" "));
}

export function stableProductKey(product, index) {
  return [
    product.id,
    product.sourceId,
    product.provider,
    product.name,
    product.region,
    product.route,
    product.price,
    product.orderUrl || product.sourceUrl,
    index
  ]
    .map((part) => encodeURIComponent(text(part, "").toWellFormed()))
    .join("|");
}

const pendingIpType = Object.freeze({ value: "pending", label: "待核验", className: "is-pending" });

export function inferIpType(product) {
  // Failed sources retain configured route hints, but no parsed plan backs them.
  if (product.status === "blocked" || product.status === "error") return pendingIpType;

  const value = [
    product.provider,
    product.name,
    product.region,
    product.route,
    product.note,
    product.hardware,
    product.bandwidth,
    product.evidence
  ]
    .filter(Boolean)
    // Explicitly negated labels are qualifications, not positive IP evidence.
    .map((part) => String(part)
      .replace(/\bnon[\s\u2010\u2011-]+(?:native|residential)(?:ip(?:v[46])?)?\b/gi, "")
      .replace(/(?:并非|並非|不是|非)\s*(?:本地住宅\s*ISP\s*家[宽寬]|家[里裡裏][云雲]|家庭[宽寬][带帶]|(?:真[实實]?)?(?:家[宽寬]|住宅)(?:\s*IP(?:v[46])?)?|原生\s*IP(?:v[46])?|[双雙]\s*ISP)/gi, ""))
    .join(" ");

  if (/真(?:[实實])?家[宽寬]|家庭[宽寬][带帶]|家[里裡裏][云雲]|真[实實]住宅|本地住宅\s*ISP\s*家[宽寬]|home broadband/i.test(value)) {
    return { value: "home", label: "真家宽", className: "is-home" };
  }
  if (/双\s*ISP|雙\s*ISP|\bdual[-\s]?isp\b/i.test(value)) {
    return { value: "dual-isp", label: "双ISP", className: "is-isp" };
  }
  if (/住宅|家宽|家寬|\bresidential(?:ip(?:v[46])?)?\b|AT&T|Frontier|T-Mobile|HiNet|HKT|HGC|HKBN|iCable|SoftBank|KDDI|Biglobe|Atlas Networks/i.test(value)) {
    return { value: "residential", label: "住宅IP", className: "is-residential" };
  }
  if (/原生\s*IP|\bnative(?:ip(?:v[46])?)?\b/i.test(value)) {
    return { value: "native", label: "原生IP", className: "is-native" };
  }
  return pendingIpType;
}

export function evidenceText(product) {
  return normalizeSearch(
    [
      product.evidence,
      product.status,
      product.statusLabel,
      product.note,
      product.raw?.strategy,
      product.raw?.stockLabel,
      product.raw?.official?.outcome
    ]
      .filter(Boolean)
      .join(" ")
  );
}

export function numericStockCount(product) {
  if (product.stockCount === undefined || product.stockCount === null || product.stockCount === "") return null;
  const value = Number(product.stockCount);
  return Number.isFinite(value) ? value : null;
}

export function evidenceBadge(product) {
  const evidence = blockedFetchEvidence(product);
  const stockCount = numericStockCount(product);
  const hasPreciseStock = stockCount !== null;

  if (hasFetchError(product)) {
    return { value: "error", label: "抓取失败", className: "is-error" };
  }
  if (product.status === "unavailable" || stockCount === 0) {
    return { value: "unavailable", label: "不可订购", className: "is-unavailable" };
  }
  if (hasPreciseStock) {
    return { value: "stock-count", label: `精确库存 ${stockCount}`, className: "is-count" };
  }
  if (isOfficialAaitrStock(product)) {
    return { value: "official-stock", label: "官方有货标记", className: "is-official" };
  }
  if (isReaderSnapshot(product)) {
    return { value: "snapshot", label: "第三方快照", className: "is-snapshot" };
  }
  if (product.status === "blocked" || mentionsBlockedFetch(evidence)) {
    return { value: "blocked", label: "直连受阻", className: "is-blocked" };
  }
  if (product.status === "available" && product.orderUrl) {
    return { value: "official-order", label: "官方订购入口", className: "is-official" };
  }
  return { value: "unverified", label: "证据待核验", className: "is-unknown" };
}

// Availability needs a checkout, a known positive quantity, or an observed
// AaITR plan-level stock signal. A badge alone cannot establish availability.
export function hasAvailabilityBasis(product) {
  if (Number.isSafeInteger(product.stockCount) && product.stockCount > 0) return true;
  if (parseWebOrderUrl(product.orderUrl)) return true;
  if (isOfficialAaitrStock(product)) return true;
  return product.adapter === "aaitr_store" && product.raw?.strategy === "reader_snapshot"
    && typeof product.sourceUrl === "string" && Boolean(product.sourceUrl.trim())
    && product.raw.sourcePageUrl === product.sourceUrl
    && statusFromSnapshotStock(product.raw.stockLabel) === "available";
}

export function orderabilityRank(product) {
  const stockCount = numericStockCount(product);
  const hasOrderUrl = Boolean(product.orderUrl);
  if (product.status === "available" && stockCount !== null && stockCount > 0) return 1;
  if (product.status === "available" && hasOrderUrl) return 2;
  if (product.status === "available") return 3;
  if (product.status === "unavailable") return 4;
  if (product.status === "unknown") return 5;
  if (product.status === "blocked") return 6;
  return 7;
}

export function stableCompare(a, b) {
  return a._stableKey.localeCompare(b._stableKey, "zh-CN");
}

// Count by the normalized level, not its display label (e.g. "精确库存 3").
export const evidenceSummaryLabels = new Map([
  ["stock-count", "精确库存"], ["official-stock", "官方有货标记"], ["official-order", "官方订购入口"], ["snapshot", "第三方快照"],
  ["unavailable", "不可订购"], ["blocked", "直连受阻"], ["error", "抓取失败"], ["unverified", "待核验"]
]);

// The AaITR Reader adapter can copy its T field into route. A list of
// endpoint addresses is not routing evidence. Leave the raw record intact.
function readerEndpointRoute(product) {
  if (product.adapter !== "aaitr_store" || product.raw?.strategy !== "reader_snapshot") return false;
  const route = product.route;
  if (typeof route !== "string" || route !== product.raw.features?.T) return false;
  const endpoints = route.trim().split(/[\s,，]+/);
  return endpoints.every((endpoint) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(endpoint)
    && endpoint.split(".").every((octet) => Number(octet) <= 255));
}

function joinSpecValues(...values) {
  return values.filter((value) => typeof value === "string" && value.trim())
    .join(" / ").replace(/\s+/g, " ").trim();
}

// Older YINNET Lagom records retained Traditional Chinese labels in
// raw.features but omitted them from the displayed hardware and network spec.
// Recognize that exact old projection; do not overwrite a different or newer
// projection or rewrite the historical snapshot.
function restoreLegacyYinnetSpecs(product) {
  if (product.provider !== "YINNET" || product.adapter !== "lagom_product_list" ||
      product.status === "blocked" || product.status === "error") return product;
  const f = product.raw?.features;
  if (!f || ![f["內存"], f["硬盤"], f["帶寬"]].some((value) => typeof value === "string" && value.trim())) return product;
  const memory = f["内存"] ?? f.RAM;
  const disk = f["硬盘"] ?? f.Storage;
  const speed = f["带宽"] ?? f.Bandwidth;
  const traffic = f["流量"] ?? f["Monthly Transfer"];
  const oldHardware = joinSpecValues(f.CPU, memory, disk, f["配置"]);
  const oldBandwidth = joinSpecValues(speed, traffic, f.IP);
  const hardware = product.hardware === oldHardware
    ? joinSpecValues(f.CPU, memory ?? f["內存"], disk ?? f["硬盤"], f["配置"])
    : product.hardware;
  const bandwidth = product.bandwidth === oldBandwidth
    ? joinSpecValues(speed ?? f["帶寬"], traffic, f.IP)
    : product.bandwidth;
  return { ...product, hardware, bandwidth };
}

// LisaHost's older WHMCS projection omitted the explicit monthly traffic
// and NAT port allowances. Recognize both previous display formats because
// the monthly allowance correction preceded the NAT correction.
function restoreLegacyLisaHostSpecs(product) {
  if (product.provider !== "LisaHost" || product.adapter !== "whmcs_group" ||
      product.status === "blocked" || product.status === "error") return product;
  const f = product.raw?.features;
  if (!f) return product;
  const monthly = typeof f["月流量"] === "string" && f["月流量"].trim()
    ? "月流量 " + f["月流量"] : null;
  const ports = typeof f["NAT端口"] === "string" && f["NAT端口"].trim()
    ? "NAT端口 " + f["NAT端口"] : null;
  if (!monthly && !ports) return product;
  const oldBandwidth = joinSpecValues(f["带宽"], f["流量"], f.IP);
  const withMonthly = joinSpecValues(f["带宽"], f["流量"], monthly, f.IP);
  if (product.bandwidth !== oldBandwidth && product.bandwidth !== withMonthly) return product;
  const bandwidth = joinSpecValues(f["带宽"], f["流量"], monthly, f.IP, ports);
  return bandwidth === product.bandwidth ? product : { ...product, bandwidth };
}

// Early ZLIDC snapshots copied one catalog-wide warning onto every plan.
// Keep a manual-confirm tag when a separate plan field supports it.
function restoreLegacyZlidcNote(product) {
  if (product.provider !== "ZLIDC" || product.adapter !== "zlidc_product_wrap" ||
      product.status === "error" || product.status === "blocked" ||
      product.note !== "ZLIDC SEO/ISP product page; stock may require support confirmation for pre-order products") return product;
  const fields = [product.name, product.evidence, product.hardware, product.bandwidth, product.route,
    ...Object.entries(product.raw?.features ?? {}).flat()];
  const hasPlanWarning = fields.some((value) => typeof value === "string" &&
    /预售|pre[-\s]?order|support confirmation|客服确认|人工确认/i.test(value));
  return { ...product, note: "ZLIDC SEO/ISP product page",
    riskTags: !hasPlanWarning && Array.isArray(product.riskTags)
      ? product.riskTags.filter((tag) => tag?.value !== "manual-confirm") : product.riskTags };
}

export function normalizeProduct(product, index) {
  // The old ZoroCloud catalog attached one US/4837 hint to every card.
  // Only replace that exact projection; the historical raw evidence stays intact.
  if (product.provider === "ZoroCloud" && product.adapter === "lagom_product_list" &&
      product.sourceId === "zoro-us-4837-isp" && product.region === "美国" &&
      product.route === "4837 原生双 ISP" && product.status !== "blocked" && product.status !== "error") {
    const features = product.raw?.features ?? {};
    const carriers = ["电信", "联通", "移动"].filter((key) => typeof features[key] === "string" && features[key].trim());
    const places = carriers.map((key) => features[key].match(/^[^|｜]+[|｜]([^|｜]+)$/)?.[1].trim());
    product = { ...product,
      region: places.length && places.every((place) => place && place === places[0]) ? places[0] : null,
      route: carriers.map((key) => `${key}：${features[key]}`).join(" / ") || null };
  }
  product = restoreLegacyZlidcNote(product);
  product = restoreLegacyLisaHostSpecs(product);
  // Historical WHMCS rows predate the monitor's explicit refund warning.
  const refund = product.raw?.features?.["退款"];
  if (product.provider === "LisaHost" && product.adapter === "whmcs_group" &&
      product.status !== "blocked" && product.status !== "error" &&
      typeof refund === "string" && /^(?:特殊产品\s*[,，]\s*)?(?:无|仅退网站余额)$/.test(refund.trim()) &&
      Array.isArray(product.riskTags) && !product.riskTags.some((tag) => tag?.value === "refund-limited")) {
    product = { ...product, riskTags: [...product.riskTags.filter((tag) => tag?.value !== "no-extra-risk"),
      { value: "refund-limited", label: "退款限制", severity: "medium" }] };
  }
  product = restoreLegacyYinnetSpecs(product);
  if (readerEndpointRoute(product)) product = { ...product, route: null };
  // Earlier snapshots duplicated the Reader's catalog source into orderUrl.
  if (product.adapter === "aaitr_store" && product.raw?.strategy === "reader_snapshot" &&
      product.orderUrl && product.orderUrl === product.raw.sourcePageUrl) {
    product = { ...product, sourceUrl: product.raw.sourcePageUrl, orderUrl: null,
      riskTags: Array.isArray(product.riskTags) ? product.riskTags.filter((tag) => tag?.value !== "order-only") : product.riskTags };
  }
  const ipType = inferIpType(product);
  // These older catalogs put their IP category in route. Keep that signal
  // for IP classification, but show and index the plan's recorded route.
  if (product.provider === "YINNET" && product.adapter === "lagom_product_list" &&
      ["yinnet-kr-dual-isp", "yinnet-jp-dual-isp"].includes(product.sourceId) &&
      product.status !== "blocked" && product.status !== "error" && product.route === "双 ISP 住宅 IP") {
    const f = product.raw?.features;
    const route = f?.["线路"] ?? f?.["線路"] ?? f?.["綫路"];
    if (typeof route === "string" && route.trim()) product = { ...product, route: route.trim() };
  }
  const normalized = {
    ...product,
    _index: index,
    _stableKey: stableProductKey(product, index),
    _ipType: ipType,
    _recurringQuote: recurringQuote(product, numericPriceValue(product)),
    _searchText: searchableText(product)
  };
  const evidence = product.evidenceLevel;
  normalized._evidenceBadge = evidenceSummaryLabels.has(evidence?.value)
    && typeof evidence.label === "string" && evidence.label.trim()
    && typeof evidence.className === "string" && evidence.className.trim()
    ? evidence
    : evidenceBadge(normalized);
  return normalized;
}

export function numericPriceValue(product) {
  const raw = product.priceValue;
  const price = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  return Number.isFinite(price) ? price : null;
}

export function priceBandFor(product) {
  const price = numericPriceValue(product);
  return priceBands.find((band) => band.test(price))?.value ?? "unknown";
}
