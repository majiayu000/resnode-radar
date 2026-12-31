import { parse } from "node-html-parser";
import { currencies } from "../../price-quote.js";
import { parseWebOrderUrl } from "../../evidence.js";
import { isDisabledOrderLink } from "./whmcs-checkout.mjs";

const defaultCardSelector = ".product, .package";
const defaultNameSelector = ".package-title, .product-title, h3, h4";
const invoiceNumber = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
// Accept an explicit ISO unit before or after a complete amount, not a SKU suffix.
const isoPrice = String.raw`(?<![\w.,+-])(?:(?:${currencies})\s*${invoiceNumber}(?:\s*(?:${currencies}|元))?|${invoiceNumber}\s*(?:${currencies}))(?![\w.,])`;
const pricePattern = new RegExp(String.raw`[$¥￥€£]\s*[0-9][0-9,.]*(?:\.[0-9]+)?\s*(?:(?:${currencies})(?![A-Za-z])|元)?|[0-9][0-9,.]*(?:\.[0-9]+)?\s*元|${isoPrice}`, "i");
const stockPattern = /([+-]?[\d.][\d.,，]*)\s*可用|Sold Out|Out of Stock|缺货中|缺货|售罄|已售罄/gi;

function firstText(card, selectors, cleanText) {
  for (const selector of selectors.split(",")) {
    for (const node of card.querySelectorAll(selector.trim())) {
      const value = cleanText(node.text);
      if (value) return value;
    }
  }
  return "";
}

// Deleted text is not evidence of current pricing, stock, specifications or routing.
// Keep the original card so checkout can inspect the actual link ancestors.
function currentOfferCard(card) {
  if (!card.querySelector("del, s")) return card;
  const copy = card.clone();
  for (const obsolete of copy.querySelectorAll("del, s")) obsolete.remove();
  return copy;
}

function extractPrice(card, text, cleanText) {
  const priceTexts = card.querySelectorAll(".price-amount, .price, .product-price, .package-price")
    .map((node) => cleanText(node.text)).filter(Boolean);
  for (const value of priceTexts.length ? priceTexts : [text]) {
    const match = value.match(pricePattern);
    if (match) return cleanText(match[0]);
  }
  return null;
}

// In unstructured cards the cycle can follow the amount inline or occupy the
// next line. A monthly transfer allowance is not a price's billing period.
const standaloneCycle = /^(?:\/\s*)?(每(?:半年|[月季年])|季度|(?:半年|[月季年])(?:[缴繳付])?|month(?:ly)?|quarter(?:ly)?|semi[- ]?annually|annual(?:ly)?|year(?:ly)?)$/i;

// A second currency amount (with either a symbol or a code) is still part
// of the observed quote. A bare upper bound is only recognized for ranges
// when it ends the line or is followed by an existing billing-period label.
const nextMoneyAmount = new RegExp(String.raw`^(?:(?:[$¥￥€£]|(?:${currencies})\b)\s*\d[\d,.]*|\d[\d,.]*\s*(?:${currencies}|元)(?![A-Za-z]))`, "i");

function isCompoundPrice(after) {
  const range = after.match(/^(?:[-–—~～至到]|\bto\b)\s*(.+)$/i)?.[1];
  if (range) {
    if (nextMoneyAmount.test(range)) return true;
    const remainder = range.match(/^\d[\d,.]*(.*)$/)?.[1].trim();
    if (remainder !== undefined && (!remainder || standaloneCycle.test(remainder))) return true;
  }
  // An explicitly stated billing period may precede a one-time surcharge.
  const extra = after.match(/^(.*?)\s*(?:\+|\bplus\b)\s*(.+)$/i);
  return Boolean(extra && (!extra[1] || standaloneCycle.test(extra[1])) && nextMoneyAmount.test(extra[2]));
}

function quotedPrice(card, lines, price, cleanText) {
  const explicitCycle = cleanText(card.querySelector(".price-cycle, .cycle, .billing-cycle")?.text);
  for (const [index, line] of lines.entries()) {
    const amount = line.match(pricePattern);
    if (!amount || cleanText(amount[0]) !== price) continue;
    // A starting price is a lower bound, not a fixed quote. Require the
    // qualifier to touch the quoted amount on its own price line.
    const before = line.slice(0, amount.index).trimEnd();
    const prefix = before.match(/(?:^|\s)(起[价價]?|starting (?:at|from)|from)\s*[:：]?$/i)?.[1];
    const after = line.slice(amount.index + amount[0].length).trim();
    if (isCompoundPrice(after)) {
      // Keep the complete quote, including a stated upper bound or fee.
      // The UI intentionally does not calculate a monthly cost for this text.
      const period = explicitCycle && !line.toLowerCase().includes(explicitCycle.toLowerCase()) ? explicitCycle : "";
      return { label: line, period };
    }
    const suffix = after.match(/^起(?:售)?(?=\s|\/|$)/)?.[0];
    const label = [prefix, price, suffix].filter(Boolean).join(" ");
    const rest = after.slice(suffix?.length ?? 0).trim();
    const period = explicitCycle || (rest || lines[index + 1] || "").match(standaloneCycle)?.[1] || "";
    return { label, period };
  }
  return { label: price, period: explicitCycle };
}

function lagomFeatureMap(card, lines, cleanText) {
  const out = {};
  const candidates = [...card.querySelectorAll(".package-features li, .product-features li, li")].map((li) => cleanText(li.text));
  for (const line of [...candidates, ...lines]) {
    // An explicit compound label is one key: "CPU Model" must not occupy
    // the CPU slot. Keep address colons in legacy "IP fe80::1" value lines.
    const labelled = line.match(/^([\p{L}][\p{L}\p{N}_-]*(?:\s+[\p{L}][\p{L}\p{N}_-]*)*)\s*[:：]\s*(.+)$/u);
    if (labelled && !/^IP\s+[a-f0-9:]+:[a-f0-9:]+(?:\/\d+)?(?:\s|$)/i.test(line)) {
      out[cleanText(labelled[1])] ??= cleanText(labelled[2]);
      continue;
    }
    const direct = line.match(/^(CPU|内存|內存|硬盘|硬盤|带宽|帶寬|流量|IP|系统|Bandwidth|RAM|Storage|Monthly Transfer)\s*[:：]?\s*(.+)$/i);
    if (direct) {
      out[cleanText(direct[1])] ??= cleanText(direct[2]);
      continue;
    }
    const reverse = line.match(/^(.+?)\s+(CPU|内存|內存|硬盘|硬盤|带宽|帶寬|流量|IP|RAM|Storage|Bandwidth)$/i);
    if (reverse) out[cleanText(reverse[2])] ??= cleanText(reverse[1]);
    const kv = line.match(/^([^:：]{1,14})[:：]\s*(.+)$/);
    if (kv) out[cleanText(kv[1])] ??= cleanText(kv[2]);
  }
  return out;
}

function locationAndRoute(source, features, lines) {
  if (source.carrierRouteFields) {
    const carriers = source.carrierRouteFields.filter((field) => features[field]);
    // Only publish a region when every reported carrier names the same place.
    // Keep their original route descriptions even when the locations disagree.
    const locations = carriers.map((field) => features[field].match(/^[^|｜]+[|｜]([^|｜]+)$/)?.[1].trim());
    return {
      region: locations.length && locations.every((place) => place && place === locations[0]) ? locations[0] : null,
      route: carriers.map((field) => `${field}：${features[field]}`).join(" / ") || null
    };
  }
  const routeLine = lines.find((line) => /测试\s*IP|NTT|GTT|Cogent|HKC|TM|Tier-1|家宽|ISP/i.test(line));
  // Per-plan route labels are more specific than the source-wide IP category.
  const cardRoute = features["线路"] ?? features["線路"] ?? features["綫路"];
  return { region: source.regionHint ?? null, route: cardRoute ?? source.routeHint ?? routeLine ?? null };
}

function stockState(text) {
  for (const match of text.matchAll(stockPattern)) {
    if (match[1] == null) return { status: "unavailable", label: match[0], count: 0 };

    // “IPv6 可用” describes a network feature, not six available plans.
    // Skip quantities embedded in identifiers and keep looking for stock evidence.
    if (/\w/.test(text.charAt(match.index - 1))) continue;

    // Validate the whole token: matching just the last digits turns 1,000 into zero.
    const digits = match[1].replaceAll("，", ",");
    if (!/^\+?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(digits)) continue;
    const count = Number(digits.replaceAll(",", ""));
    if (!Number.isSafeInteger(count)) continue;
    return { status: count > 0 ? "available" : "unavailable", label: `${count} 可用`, count };
  }
  return { status: null, label: "", count: null };
}

// Some Lagom cards nest the live count inside their title (e.g. "UK-ISP-A 6 可用").
// Keep the original card text for stock detection, but not for the plan's name or fallback ID.
function nameWithoutStockCount(title) {
  const suffix = title.match(/\s+(\+?\d[\d,，]*\s*可用)$/);
  return suffix && stockState(suffix[1]).count !== null ? title.slice(0, suffix.index) : title;
}

// Only a route already observed as this catalog is known to be a listing.
// Do not assume an unrelated one-segment store route is not a product.
function catalogStoreKey(url) {
  const rp = url.searchParams.get("rp");
  let path = url.pathname;
  if (rp !== null) {
    if (url.searchParams.getAll("rp").length !== 1 ||
        !path.endsWith("/index.php") || !/^\/store(?:\/|$)/i.test(rp)) return null;
    path = path.slice(0, -"/index.php".length) + rp;
  }
  path = path.replace(/\/index\.php(?=\/store(?:\/|$))/i, "").replace(/\/+$/, "");
  if (!/\/store(?:\/[^/?#]+)?$/i.test(path)) return null;
  return url.origin + path;
}

function planLinks(card, baseUrl, sourceUrl, cleanText) {
  const catalogs = new Set([baseUrl, sourceUrl].map((url) => catalogStoreKey(new URL(url))).filter(Boolean));
  let disabledUrl = null;
  const links = card.querySelectorAll("a");
  for (const link of links) {
    // Deleted checkout links are retired, not even fallback plan identities.
    if (link.closest("del") || link.closest("s")) continue;
    const text = cleanText(link.text);
    const href = link.getAttribute("href");
    if (!href || href === "#") continue;
    if (/立即购买|立即订购|在线订购|Order|Buy|Purchase/i.test(text) || /\/store\//i.test(href)) {
      const target = parseWebOrderUrl(href, baseUrl);
      if (!target) continue;
      // Cart navigation is not a plan checkout, regardless of query ordering.
      if (/\/cart\.php$/i.test(target.pathname) && [...target.searchParams].some(([key, value]) =>
        key.toLowerCase() === "a" && /^view/i.test(value))) continue;
      const url = target.href;
      // A link back to the source/observed listing cannot establish checkout.
      // Other query parameters may represent an actual checkout action.
      if ([...target.searchParams.keys()].every((key) => key === "rp") &&
          catalogs.has(catalogStoreKey(target))) continue;
      if (!isDisabledOrderLink(link)) return { orderUrl: url, identityUrl: url };
      // A disabled store link can still identify a plan across stock changes.
      disabledUrl ??= url;
    }
  }
  return { orderUrl: null, identityUrl: disabledUrl };
}

function recordId(source, name, identityUrl, index) {
  const url = identityUrl ? new URL(identityUrl) : null;
  const path = url?.searchParams.get("rp") ?? url?.pathname;
  const orderSlug = path?.match(/\/store\/([^/]+\/[^/]+)\/?$/i)?.[1];
  if (orderSlug) return `${source.id}:store:${orderSlug}`;
  const pid = url?.searchParams.get("pid");
  if (pid) return `${source.id}:pid:${pid}`;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "");
  return slug ? `${source.id}-${slug}` : `${source.id}:card:${index + 1}`;
}

export function parseLagomProductList(source, fetchResult, fetchedAt, helpers) {
  const { cleanText, nodeLines, parsePriceValue } = helpers;
  const root = parse(fetchResult.html);
  const cards = root.querySelectorAll(source.cardSelector ?? defaultCardSelector);
  if (cards.length === 0) throw new Error("Lagom product cards not found");

  const records = [];
  cards.forEach((card, index) => {
    const offerCard = currentOfferCard(card);
    const offerLines = nodeLines(offerCard, cleanText);
    const selectors = source.nameSelector ?? defaultNameSelector;
    const liveHeading = firstText(offerCard, selectors, cleanText);
    // Do not promote the price to a title when the only named heading was retired.
    if (!liveHeading && offerCard !== card && firstText(card, selectors, cleanText)) return;
    const heading = liveHeading || offerLines[0] || "";
    const name = nameWithoutStockCount(heading);
    const offerText = cleanText(offerLines.join(" "));
    const price = extractPrice(offerCard, offerText, cleanText);
    if (!name || /购买建议|精选|ZoroCare/i.test(name)) return;

    // A price is not required to report observed stock, but an unpriced card
    // without stock evidence may be a navigation or promotional card.
    const stock = stockState(offerText);
    if (!price && stock.count === null) return;
    const { label: priceLabel, period } = price
      ? quotedPrice(offerCard, offerLines, price, cleanText)
      : { label: null, period: "" };
    const features = lagomFeatureMap(offerCard, offerLines, cleanText);
    const { orderUrl, identityUrl } = planLinks(card, fetchResult.finalUrl ?? source.url, source.url, cleanText);
    const status = stock.status ?? (orderUrl ? "available" : "unknown");
    const statusLabel = stock.label || (orderUrl ? "可订购入口" : "未知");
    // English labels are parsed case-insensitively. Fold only the display
    // lookup so raw.features and configured carrier fields retain their spelling.
    const specs = Object.create(null);
    for (const [label, value] of Object.entries(features)) specs[label.toLowerCase()] ??= value;
    const hardware = cleanText([
      specs.cpu,
      specs["内存"] ?? specs.ram ?? specs["內存"],
      specs["硬盘"] ?? specs.storage ?? specs["硬盤"],
      specs["配置"]
    ].filter(Boolean).join(" / "));
    const bandwidth = cleanText([
      specs["带宽"] ?? specs.bandwidth ?? specs["帶寬"],
      specs["流量"] ?? specs["monthly transfer"],
      specs.ip
    ].filter(Boolean).join(" / "));
    const { region, route } = locationAndRoute(source, features, offerLines);
    const noteLines = offerLines
      .filter((line) => line !== heading && line !== name && line !== price && line !== period)
      .filter((line) => !/立即购买|立即订购|在线订购|可用|起价/i.test(line))
      .filter((line) => !Object.values(features).includes(line))
      .slice(0, 3);

    records.push({
      id: recordId(source, name, identityUrl, index),
      sourceId: source.id,
      provider: source.provider,
      category: source.category,
      adapter: source.adapter,
      sourceUrl: source.url,
      finalUrl: fetchResult.finalUrl ?? source.url,
      fetchedAt,
      httpStatus: fetchResult.statusCode ?? null,
      region,
      route,
      name,
      note: source.note ?? cleanText(noteLines.join(" / ")),
      hardware,
      bandwidth,
      price: period ? `${priceLabel}/${period}` : priceLabel,
      priceValue: parsePriceValue(price),
      status,
      statusLabel,
      stockCount: stock.count,
      orderUrl,
      evidence: `${source.provider} Lagom product card parsed from official page; stock=${stock.label || "not stated"}; order=${orderUrl ? "yes" : "no"}`,
      raw: {
        features,
        sourceCardIndex: index
      }
    });
  });

  if (records.length === 0) throw new Error("Lagom product cards found but no priced or stock-backed products");
  // Preserve short IDs for unique slugs; keep group/slug when groups collide.
  const storePrefix = `${source.id}:store:`;
  const shortId = (id) => id.startsWith(storePrefix) ? storePrefix + id.slice(id.lastIndexOf("/") + 1) : id;
  const counts = new Map();
  for (const { id } of records) {
    const key = shortId(id);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const record of records) {
    const key = shortId(record.id);
    if (counts.get(key) === 1) record.id = key;
    else if (record.id.startsWith(`${source.id}-`)) record.id += `:${record.raw.sourceCardIndex + 1}`;
  }
  return records;
}
