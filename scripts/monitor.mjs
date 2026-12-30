import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { URL } from "node:url";
import { parse } from "node-html-parser";
import { validateSnapshot } from "./snapshot-validation.mjs";
import { blockedFetchEvidence, hasBlockedCatalogFallback, isCatalogAttempt, hasFetchError, isReaderSnapshot, mentionsBlockedFetch, parseWebOrderUrl } from "../evidence.js";
import { isOfficialAaitrStock, matchSnapshotHeading, statusFromSnapshotStock, stockLabelFromText, stripStockLabels } from "./aaitr-snapshot-stock.mjs";
import { parseLagomProductList } from "./adapters/lagom-product-list.mjs";
import { parseZlidcProductWrap } from "./adapters/zlidc-product-wrap.mjs";
import { whmcsCheckout } from "./adapters/whmcs-checkout.mjs";

const sources = JSON.parse(readFileSync("monitor/sources.json", "utf8"));
const userAgent = "Mozilla/5.0 ResNodeMonitor/0.1 (+https://github.com/majiayu000/resnode-radar)";
const execFileAsync = promisify(execFile);
const antiBotPattern = /Just a moment|cf_chl|challenge-platform|Enable JavaScript and cookies|cf-turnstile|正在进行安全验证|Cloudflare Ray ID|cf-mitigated/i;
const monitorConcurrency = Number(process.env.MONITOR_CONCURRENCY ?? 5);
const fetchRetries = Number(process.env.MONITOR_FETCH_RETRIES ?? 2);

function cleanText(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .replace(/\u00a0/g, " ")
    .trim();
}

function statusRank(status) {
  if (status === "available") return 1;
  if (status === "unavailable") return 2;
  if (status === "unknown") return 3;
  if (status === "blocked") return 4;
  return 5;
}

function parsePriceValue(priceText) {
  const normalized = cleanText(priceText).replace(/,/g, "");
  const match = normalized.match(/([0-9]+(?:\.[0-9]+)?)/);
  return match ? Number(match[1]) : null;
}

function numericStockCount(product) {
  if (product.stockCount === undefined || product.stockCount === null || product.stockCount === "") return null;
  const value = Number(product.stockCount);
  return Number.isFinite(value) ? value : null;
}

function productEvidenceFields(product) {
  return [
    product.evidence,
    product.status,
    product.statusLabel,
    product.note,
    product.name,
    product.route,
    product.hardware,
    product.bandwidth,
    product.raw?.strategy,
    product.raw?.stockLabel
  ].filter(Boolean);
}

function productEvidenceText(product) {
  return cleanText(productEvidenceFields(product).join(" "));
}

function evidenceLevel(product) {
  const evidence = blockedFetchEvidence(product);
  const stockCount = numericStockCount(product);
  const hasPreciseStock = stockCount !== null;

  if (hasFetchError(product)) {
    return { value: "error", label: "抓取失败", className: "is-error", rank: 6 };
  }
  if (product.status === "unavailable" || stockCount === 0) {
    return { value: "unavailable", label: "不可订购", className: "is-unavailable", rank: 5 };
  }
  if (hasPreciseStock) {
    return { value: "stock-count", label: `精确库存 ${stockCount}`, className: "is-count", rank: 1 };
  }
  if (isOfficialAaitrStock(product)) {
    return { value: "official-stock", label: "官方有货标记", className: "is-official", rank: 2 };
  }
  if (isReaderSnapshot(product)) {
    return { value: "snapshot", label: "第三方快照", className: "is-snapshot", rank: 4 };
  }
  if (product.status === "blocked" || mentionsBlockedFetch(evidence)) {
    return { value: "blocked", label: "直连受阻", className: "is-blocked", rank: 5 };
  }
  if (product.status === "available" && product.orderUrl) {
    return { value: "official-order", label: "官方订购入口", className: "is-official", rank: 2 };
  }
  return { value: "unverified", label: "证据待核验", className: "is-unknown", rank: 6 };
}

function addRiskTag(tags, value, label, severity = "medium") {
  if (!tags.some((tag) => tag.value === value)) tags.push({ value, label, severity });
}

const manualConfirmationPattern = /预售|pre[-\s]?order|support confirmation|客服确认|人工确认/i;

// Bandwidth, CPU, and storage can all be shared without sharing an address.
function hasNatOrSharedIp(product) {
  const ipFields = [product.raw?.features?.IP, product.raw?.features?.["IP Address ISP"]];
  if (ipFields.some((value) => /^(?:shared|共[享用])$/i.test(cleanText(value)))) return true;
  const nat = /\b(?:cg|[ds])?nat\d*\b/i;
  const sharedBeforeIp = /(?:\bshared\b|共[享用])[\s-]*(?:\d+\s*(?:个|個)?\s*)?(?:(?:public|公网|公網)[\s-]*)?ip(?:v[46])?\b/i;
  const sharedAfterIp = /\bip(?:v[46])?\s*(?:地址|address)?\s*[(（:：]?\s*(?:共[享用]|shared\b)(?=\s*(?:$|[)/,;），；]))/i;
  return [product.name, product.note, product.route, product.hardware, product.bandwidth, ...ipFields]
    .some((value) => value && (nat.test(value) || sharedBeforeIp.test(value) || sharedAfterIp.test(value)));
}

// Ignore only an entire field that explicitly waives an identity check. A
// qualification in that field or a requirement in another keeps the warning.
function hasIdentityRequirement(product) {
  const chineseWaiver = /^(?:无[需须]|不需(?:要)?|不用|免)\s*(?:进行\s*)?(?:实名(?:认证)?|身份认证|认证|KYC)$/i;
  const englishWaiver = /^(?:no[-\s]+KYC(?:\s+(?:required|needed))?|KYC(?:[-\s]+free|\s+(?:is\s+)?not\s+(?:required|needed)))$/i;
  return productEvidenceFields(product).some((field) => {
    const statement = cleanText(field).replace(/[.!。！]+$/, "").trim();
    return /实名|KYC|需要认证/i.test(statement) &&
      !chineseWaiver.test(statement) && !englishWaiver.test(statement);
  });
}

function riskTags(product) {
  const tags = [];
  const evidence = productEvidenceText(product);
  const stockCount = numericStockCount(product);

  if (product.status === "available" && stockCount === null) {
    if (product.orderUrl) addRiskTag(tags, "order-only", "仅证明可下单", "medium");
    addRiskTag(tags, "stock-unstated", "库存未明示", "medium");
  }
  if (isReaderSnapshot(product)) {
    addRiskTag(tags, "third-party-snapshot", "第三方快照", "high");
  }
  if (hasBlockedCatalogFallback(product) || product.status === "blocked" || /Cloudflare|challenge|blocked|被阻断|official direct fetch blocked/i.test(blockedFetchEvidence(product))) {
    addRiskTag(tags, "direct-blocked", "官方直连受阻", "high");
  }
  if (product.status === "error") addRiskTag(tags, "fetch-error", "抓取失败", "high");
  if (product.status === "unknown") addRiskTag(tags, "unknown-status", "状态未知", "medium");
  if (product.status === "unavailable") addRiskTag(tags, "unavailable", "当前不可订购", "high");
  if (!Number.isFinite(product.priceValue)) addRiskTag(tags, "price-missing", "价格缺失", "medium");

  const missingFields = ["region", "route", "hardware", "bandwidth"].filter((field) => !cleanText(product[field]));
  if (missingFields.length > 0) addRiskTag(tags, "incomplete-fields", "字段不完整", "medium");
  if (hasNatOrSharedIp(product)) addRiskTag(tags, "nat-shared", "NAT/共享", "medium");
  if (hasIdentityRequirement(product)) addRiskTag(tags, "identity-required", "需要实名", "high");
  // LisaHost stores refund terms in a separate WHMCS feature. Match the whole
  // value so “48小时不满意，无条件” is not mistaken for “无”.
  const refundPolicy = cleanText(product.raw?.features?.["退款"]);
  const restrictedRefund = /^(?:特殊产品\s*[,，]\s*)?(?:无|仅退网站余额)$/.test(refundPolicy);
  if (restrictedRefund || /无退款|不退款|no refund|non[-\s]?refundable/i.test(evidence)) {
    addRiskTag(tags, "refund-limited", "退款限制", "medium");
  }
  if (manualConfirmationPattern.test(evidence)) {
    addRiskTag(tags, "manual-confirm", "需客服确认", "medium");
  }

  if (tags.length === 0) addRiskTag(tags, "no-extra-risk", "未见额外风险", "low");
  return tags;
}

function enrichProductSignals(product) {
  return {
    ...product,
    evidenceLevel: evidenceLevel(product),
    riskTags: riskTags(product)
  };
}

function aaitrUrl(targetUrl, baseUrl) {
  const url = new URL(targetUrl, baseUrl);
  if (!["http:", "https:"].includes(url.protocol) ||
      !["aaitr.com", "www.aaitr.com"].includes(url.hostname) ||
      url.username || url.password) {
    throw new Error("AaITR URL must use HTTP(S), an allowed hostname and no credentials");
  }
  return url.toString();
}

async function fetchHtml(source, targetUrl = source.url, restrictAaitr = false) {
  const initialUrl = restrictAaitr ? aaitrUrl(targetUrl) : targetUrl;
  let lastError;
  for (let attempt = 0; attempt <= fetchRetries; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      let currentUrl = initialUrl;
      let response;
      for (let redirects = 0; ; redirects += 1) {
        response = await fetch(currentUrl, {
          headers: {
            "user-agent": userAgent,
            accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
          },
          redirect: restrictAaitr ? "manual" : "follow",
          signal: controller.signal
        });
        const location = response.headers.get("location");
        if (!restrictAaitr || ![301, 302, 303, 307, 308].includes(response.status) || !location) break;
        await response.body?.cancel();
        if (redirects === 20) throw new Error("AaITR HTTP redirect limit exceeded");
        currentUrl = aaitrUrl(location, currentUrl);
      }
      const html = await response.text();
      return {
        fetchedAt: new Date().toISOString(),
        ok: response.ok,
        statusCode: response.status,
        finalUrl: response.url,
        headers: Object.fromEntries(response.headers.entries()),
        html
      };
    } catch (error) {
      lastError = error;
      if (attempt === fetchRetries) break;
      await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
    } finally {
      clearTimeout(timeout);
    }
  }
  throw lastError;
}

function isAntiBotResult(fetchResult) {
  if (!fetchResult) return false;
  const cfMitigated = fetchResult.headers?.["cf-mitigated"];
  return cfMitigated === "challenge" || antiBotPattern.test(fetchResult.html ?? "");
}

function baseRecord(source, fetchResult, extra = {}) {
  return {
    id: extra.id ?? source.id,
    sourceId: source.id,
    provider: source.provider,
    category: source.category,
    adapter: source.adapter,
    sourceUrl: source.url,
    finalUrl: fetchResult?.finalUrl ?? source.url,
    fetchedAt: fetchResult?.fetchedAt ?? new Date().toISOString(),
    httpStatus: fetchResult?.statusCode ?? null,
    region: source.regionHint ?? null,
    route: source.routeHint ?? null,
    ...extra
  };
}

function blockedRecord(source, fetchResult, reason, extra = {}) {
  return baseRecord(source, fetchResult, {
    name: `${source.provider} 监控源`,
    status: "blocked",
    statusLabel: "被阻断",
    price: null,
    priceValue: null,
    hardware: null,
    bandwidth: null,
    stockCount: null,
    orderUrl: null,
    evidence: reason,
    error: reason,
    ...extra
  });
}

function errorRecord(source, fetchResult, error, extra = {}) {
  return baseRecord(source, fetchResult, {
    // Keep an invalid configured URL in attempt diagnostics, never in a public link.
    ...(parseWebOrderUrl(source.url) ? {} : {
      sourceUrl: null, finalUrl: parseWebOrderUrl(fetchResult?.finalUrl)?.href ?? null
    }),
    name: `${source.provider} 监控源`,
    status: "error",
    statusLabel: "抓取失败",
    price: null,
    priceValue: null,
    hardware: null,
    bandwidth: null,
    stockCount: null,
    orderUrl: null,
    evidence: error.message,
    error: error.message,
    ...extra
  });
}

function extractInertiaPage(html) {
  const root = parse(html);
  const script = root.querySelector('script[data-page="app"][type="application/json"]');
  if (!script) throw new Error("VIRCS Inertia JSON script not found");
  // Keep the original inventory token: JSON numbers can round before validation.
  return JSON.parse(script.text, (key, value, context) =>
    key === "available" && typeof value === "number" ? context.source : value);
}

function vircsStockCount(token) {
  if (typeof token !== "string") return null;
  const parts = /^[+-]?(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(token.trim());
  if (!parts) return null;
  const count = Number(token);
  if (!Number.isSafeInteger(count) || count < 0) return null;
  const [, whole, fraction = "", exponent = "0"] = parts;
  // Any nonzero digit to the right of the shifted decimal point is fractional,
  // even if Number() rounded it away or underflowed to zero.
  const places = fraction.length - Number(exponent);
  return places > 0 && /[1-9]/.test((whole + fraction).slice(-places)) ? null : count;
}

function parseVircs(source, fetchResult) {
  if (isAntiBotResult(fetchResult)) {
    return [blockedRecord(source, fetchResult, "Provider returned Cloudflare challenge")];
  }

  const page = extractInertiaPage(fetchResult.html);
  const data = page?.props?.data;
  const product = data?.data;
  if (!product) throw new Error("VIRCS product payload missing props.data.data");
  // Same-host redirects and cached detail pages can point at a different plan.
  // Only numeric detail routes identify a configured SKU; keep aliases compatible.
  const routeId = (url) => new URL(url).pathname.match(/^\/products\/0*(\d+)\/?$/)?.[1];
  const expectedId = routeId(source.url);
  const finalId = routeId(fetchResult.finalUrl || source.url);
  const reportedId = (typeof product.id === "string" || Number.isSafeInteger(product.id))
    ? String(product.id).trim().match(/^0*(\d+)$/)?.[1] : undefined;
  if (expectedId && ((finalId && finalId !== expectedId) || (product.id != null && reportedId !== expectedId))) {
    throw new Error(`VIRCS product identity does not match configured product ${expectedId}`);
  }
  const name = cleanText(product.name);
  if (typeof product.name !== "string" || !name) throw new Error("VIRCS product name missing or empty");
  const available = vircsStockCount(data.available);
  if (available === null) {
    throw new Error("VIRCS props.data.available missing or invalid");
  }

  // A serialized false flag is not an order path. Keep a known count even
  // when the provider does not supply a recognizable payment flag.
  const flag = typeof product.payable === "string" ? product.payable.trim().toLowerCase() : product.payable;
  const payable = [true, 1, "1", "true"].includes(flag) ? true
    : [false, 0, "0", "false"].includes(flag) ? false : null;
  const status = available === 0 || payable === false ? "unavailable"
    : payable === true ? "available" : "unknown";

  const description = Array.isArray(product.description) ? product.description : [];
  const byKey = Object.fromEntries(description.map((item) => [cleanText(item.key), cleanText(item.value)]));
  const summary = data.summary ?? {};
  const bandwidth = cleanText([summary?.["带宽"]?.name, summary?.["流量"]?.name].filter(Boolean).join(" / "));
  const hardware = cleanText([byKey.CPU, byKey["内存"], byKey["硬盘"]].filter(Boolean).join(" / "));
  const network = cleanText(summary?.["网络"]?.name ?? source.routeHint ?? "");
  // A numeric zero is a quoted amount, just like the string "0".
  const price = (data.total || data.total === 0) ? `$${data.total}/月` : null;

  return [
    baseRecord(source, fetchResult, {
      name,
      region: cleanText(product.location ?? source.regionHint),
      route: network,
      note: cleanText(product.subtitle ?? ""),
      hardware,
      bandwidth,
      price,
      priceValue: parsePriceValue(price),
      status,
      statusLabel: status === "available" ? `可订购 · ${available}` : status === "unavailable" ? "不可订购" : "未知",
      stockCount: available,
      orderUrl: payable === true ? source.url : null,
      evidence: `VIRCS props.data.available=${available}; total=${data.total ?? "unknown"}`,
      raw: {
        productId: product.id,
        status: product.status,
        payable: product.payable
      }
    })
  ];
}

function featureMap(card) {
  const out = {};
  for (const li of card.querySelectorAll("li")) {
    const value = cleanText(li.querySelector("b")?.text ?? "");
    const label = cleanText(li.text.replace(value, ""));
    if (label && value) out[label] = value;
  }
  return out;
}

function parseWhmcsGroup(source, fetchResult) {
  if (isAntiBotResult(fetchResult)) {
    return [blockedRecord(source, fetchResult, "Provider returned anti-bot challenge")];
  }

  const root = parse(fetchResult.html);
  const cards = root.querySelectorAll("#products .card");
  if (cards.length === 0) throw new Error("WHMCS product cards not found");

  return cards.map((card, index) => {
    const name = cleanText(card.querySelector("h4")?.text);
    const priceCore = cleanText(card.querySelector(".price-cls")?.text);
    const period = cleanText(card.querySelector(".text-small.text-muted")?.text);
    const { id, pid, orderUrl, orderText } = whmcsCheckout(card, fetchResult.finalUrl || source.url, source.id, index);
    const features = featureMap(card);
    const hardware = cleanText([features.CPU, features["内存"], features["硬盘"]].filter(Boolean).join(" / "));
    const monthlyTraffic = features["月流量"] ? `月流量 ${features["月流量"]}` : null;
    const natPorts = features["NAT端口"] ? `NAT端口 ${features["NAT端口"]}` : null;
    const bandwidth = cleanText([features["带宽"], features["流量"], monthlyTraffic, features.IP, natPorts].filter(Boolean).join(" / "));
    const description = cleanText(card.querySelector("p")?.text);
    const price = priceCore ? `${priceCore}${period ? `/${period}` : ""}` : null;

    return baseRecord(source, fetchResult, {
      id,
      name,
      region: source.regionHint ?? null,
      route: source.routeHint ?? null,
      note: description,
      hardware,
      bandwidth,
      price,
      priceValue: parsePriceValue(priceCore),
      status: orderUrl ? "available" : "unknown",
      statusLabel: orderUrl ? "可订购" : "未知",
      stockCount: null,
      orderUrl,
      evidence: orderUrl ? `WHMCS order link found; pid=${pid}; button=${cleanText(orderText)}` : "WHMCS product card found without order link",
      raw: {
        pid,
        features,
        sourceCardIndex: index
      }
    });
  });
}

function orderedUniqueUrls(urls) {
  const seen = new Set();
  const out = [];
  for (const url of urls) {
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

function summarizeAttempt(strategy, targetUrl, fetchResult, outcome, note) {
  let title = null;
  if (fetchResult?.html) {
    try {
      title = cleanText(parse(fetchResult.html).querySelector("title")?.text).slice(0, 120);
    } catch {
      title = null;
    }
  }
  return {
    strategy,
    fetchedAt: fetchResult?.fetchedAt,
    url: targetUrl,
    finalUrl: fetchResult?.finalUrl ?? targetUrl,
    httpStatus: fetchResult?.statusCode ?? null,
    ok: Boolean(fetchResult?.ok),
    via: fetchResult?.via ?? "http",
    bytes: fetchResult?.html?.length ?? 0,
    outcome,
    note,
    title: title || undefined
  };
}

function summarizeErrorAttempt(strategy, targetUrl, error) {
  return {
    strategy,
    url: targetUrl,
    finalUrl: targetUrl,
    httpStatus: null,
    ok: false,
    via: strategy === "headless_chrome" ? "headless_chrome" : "http",
    bytes: 0,
    outcome: "error",
    note: error.message,
    error: error.message
  };
}

function extractUrlsFromText(baseUrl, text) {
  const matches = String(text ?? "").matchAll(/(?:(?:[a-z][a-z0-9+.-]*:)?\/\/[^\s"'<>)]*|\/(?:store\/[a-z0-9_-]+|cart\.php\?gid=\d+))/gi);
  const urls = [];
  for (const match of matches) {
    const rawUrl = match[0].replace(/[.,;]+$/, "");
    try {
      urls.push(aaitrUrl(rawUrl, baseUrl));
    } catch {
      continue;
    }
  }
  return orderedUniqueUrls(urls);
}

function nodeLines(node) {
  const structured = node?.structuredText ?? node?.text ?? "";
  return structured
    .split(/\n|[-]{4,}/)
    .map(cleanText)
    .filter(Boolean);
}

function textFeatureMap(text) {
  const out = {};
  for (const line of String(text ?? "").split(/\n|[-]{4,}/)) {
    const cleaned = cleanText(line);
    const match = cleaned.match(/^([^:：]{1,16})[:：]\s*(.+)$/);
    if (match) out[cleanText(match[1])] = cleanText(match[2]);
  }
  return out;
}

function firstProductText(node, selectors) {
  for (const selector of selectors) {
    const value = cleanText(node.querySelector(selector)?.text);
    if (value) return value;
  }
  return "";
}

function stripStockWords(text) {
  return cleanText(
    stripStockLabels(cleanText(text))
      .replace(/Order Now|立即购买|加入购物车|Add to Cart/gi, "")
  );
}

function extractAaitrName(node, index) {
  for (const candidate of node.querySelectorAll("span, h3, h4, strong")) {
    const id = candidate.getAttribute("id") ?? "";
    if (/-name$/i.test(id)) return stripStockWords(candidate.text);
  }

  const direct = stripStockWords(firstProductText(node, ["h4", "h3", ".product-title", ".product-name", "header"]));
  if (direct) return direct;

  const line = nodeLines(node).find((item) => {
    if (/^(Starting from|从开始|Monthly|月缴|Order Now|立即购买|FREE|免费)/i.test(item)) return false;
    if (/点我查看|查看购物车|Choose Another Category|查看其他分类/i.test(item)) return false;
    return item.length <= 80;
  });
  return stripStockWords(line) || `AaITR 产品 ${index + 1}`;
}

function extractAaitrPrice(text) {
  const quote = /^(?:Starting from\s+|起\s*)?(?:[¥￥]\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*CNY|(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*元)(?:\s*\/\s*(?:月|每月|年|每年|monthly|yearly))?$/i;
  const explicit = new Set();
  const standalone = new Set();
  // Other monetary amounts in the card may be fees or optional add-ons.
  for (const line of String(text ?? "").split(/\r?\n/).map(cleanText)) {
    const field = line.match(/^(?:价格|價格|Price)\s*[:：]\s*(.+)$/i);
    const value = field?.[1] ?? line;
    if (quote.test(value)) (field ? explicit : standalone).add(value);
  }
  const candidates = explicit.size ? explicit : standalone;
  return candidates.size === 1 ? [...candidates][0] : null;
}

function aaitrProductNodes(root) {
  const selectors = ["#products .product", "#products .card", ".products .product", ".products .card", ".product-list .product"];
  const seen = new Set();
  const nodes = [];
  for (const selector of selectors) {
    for (const node of root.querySelectorAll(selector)) {
      if (seen.has(node)) continue;
      seen.add(node);
      nodes.push(node);
    }
  }
  return nodes;
}

// A separate, explicitly named add-on can be unavailable while its plan is
// available (and vice versa). Ignore only a whole add-on status statement;
// mixed or unrecognized warnings retain the conservative negative precedence.
function isAaitrAddonStockLine(line, name) {
  const label = stockLabelFromText(line);
  if (!label) return false;
  const offset = line.indexOf(label);
  const subject = line.slice(0, offset).trim().replace(/[\s:：]+$/, "");
  if (subject === name || !/^(?:\s+for now)?[.!。！]?$/i.test(line.slice(offset + label.length))) return false;
  return /^(?:(?:optional|additional|extra|add-on)\s+)+(?:IPs?|IPv[46]|IP(?:v[46])? addresses|volumes?|backups?|ports?|storage)(?:\s+(?:are|is))?$/i.test(subject)
    || /^(?:可[选選]|[额額]外|附加|加[购購])\s*(?:IP(?:v[46])?|硬[盘盤]|端口|[备備]份)$/i.test(subject);
}

function parseAaitrStorePage(source, fetchResult, strategy, attempt) {
  if (isAntiBotResult(fetchResult)) return [];

  const root = parse(fetchResult.html);
  const cards = aaitrProductNodes(root);
  if (cards.length === 0) throw new Error("AaITR WHMCS product blocks not found");

  const records = [];
  cards.forEach((card, index) => {
    const fullText = card.structuredText || card.text || "";
    const name = extractAaitrName(card, index);
    const price = extractAaitrPrice(fullText);
    const { id, pid, orderUrl } = whmcsCheckout(card, fetchResult.finalUrl ?? source.url, source.id, index);
    const lines = nodeLines(card);
    const stockLabel = stockLabelFromText(lines.filter((line) => !isAaitrAddonStockLine(line, name)).join(" "));
    const stockStatus = statusFromSnapshotStock(stockLabel);
    // A sales phrase or an add-on's availability is not the plan's stock signal.
    const planStock = stockStatus === "available" && lines.some((line) => {
      if (line === stockLabel) return true;
      const heading = matchSnapshotHeading(line);
      return heading && stripStockWords(heading[1]) === name && heading[2] === stockLabel;
    });
    const features = textFeatureMap(fullText);
    const hardware = cleanText([features.CPU, features["内存"] ?? features.RAM, features["硬盘"] ?? features.Disk].filter(Boolean).join(" / "));
    const bandwidth = cleanText([features["带宽"] ?? features.Bandwidth, features["流量"] ?? features.Traffic, features["转发"] ?? features["Port Forwarding"]].filter(Boolean).join(" / "));
    const hasProductSignal = name && (price || stockLabel || orderUrl || /静态家宽|动态NAT|住宅家宽/i.test(fullText));
    if (!hasProductSignal) return;

    const status = stockStatus === "unavailable" ? "unavailable" : orderUrl || planStock ? "available" : "unknown";
    const statusLabel = status === "available" ? stockLabel || "可订购" : status === "unavailable" ? stockLabel || "售罄" : "未知";
    records.push(baseRecord(source, fetchResult, {
      id,
      sourceUrl: fetchResult.finalUrl ?? source.url,
      name,
      region: features["位置"] ?? features.Location ?? source.regionHint ?? null,
      route: features.IP ?? source.routeHint ?? null,
      note: nodeLines(card).filter((line) => /^点我查看|需要实名认证|静态IP|保证|IP[:：]/.test(line)).join(" / "),
      hardware,
      bandwidth,
      price,
      priceValue: parsePriceValue(price),
      status,
      statusLabel,
      stockCount: null,
      orderUrl,
      evidence: `AaITR ${strategy} parsed WHMCS product; stock=${stockLabel || "not stated"}; order=${orderUrl ? "yes" : "no"}`,
      raw: {
        pid,
        stockLabel,
        ...(planStock && { stockBasis: "plan_label" }),
        features,
        strategy,
        attempt
      }
    }));
  });

  if (records.length === 0) throw new Error("AaITR product blocks found but no product signals");
  return records;
}

function stripMarkdown(value) {
  return cleanText(
    String(value ?? "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\*\*/g, "")
      .replace(/`/g, "")
      .replace(/^\s*[-*]\s+/, "")
  );
}

function readerTargetUrl(source, sourcePageUrl) {
  const baseUrl = source.readerSnapshot?.baseUrl ?? "https://r.jina.ai/";
  return `${baseUrl.replace(/\/?$/, "/")}${sourcePageUrl}`;
}

function readerPathSlug(sourcePageUrl, index) {
  const url = new URL(sourcePageUrl);
  const path = url.pathname.replace(/^\/+|\/+$/g, "").replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  // Named stores are identified by their path; WHMCS serves different
  // catalogs from the same cart.php path, selected by a numeric group ID.
  const gid = url.searchParams.get("gid");
  const group = /\/cart\.php$/i.test(url.pathname) && gid !== null && /^\d+$/.test(gid) ? `~gid-${gid}` : "";
  return `${path || "page"}${group}-${index + 1}`;
}

function parseAaitrReaderSnapshot(source, fetchResult, sourcePageUrl, attempt) {
  const content = String(fetchResult.html ?? "").split(/Markdown Content:\s*/i).at(1) ?? fetchResult.html;
  const lines = String(content)
    .split(/\r?\n/)
    .map(stripMarkdown)
    .filter(Boolean)
    .filter((line) => !/^Title:|^URL Source:|^Markdown Content:/i.test(line))
    .filter((line) => !/^[-\s]+$/.test(line));

  const blocks = [];
  let current = null;
  for (const line of lines) {
    const header = matchSnapshotHeading(line);
    // A labeled add-on fact is plan body text, not another product heading.
    // Bare plan names such as "Extra volumes Sold Out" remain valid headings.
    const addonFact = header && /(?:\s(?:are|is)|[:：])$/i.test(header[1]) &&
      isAaitrAddonStockLine(line, current?.name);
    if (header && !addonFact && !/^点我查看|^需要实名认证|^静态IP/i.test(line)) {
      if (current) blocks.push(current);
      current = {
        name: stripStockWords(header[1]),
        stockLabel: cleanText(header[2]),
        lines: []
      };
      continue;
    }
    if (current) current.lines.push(line);
  }
  if (current) blocks.push(current);

  const records = blocks.map((block, index) => {
    const bodyText = block.lines.join("\n");
    const features = textFeatureMap(bodyText);
    const hardware = cleanText([features.CPU, features["内存"] ?? features.RAM, features["硬盘"] ?? features.Disk].filter(Boolean).join(" / "));
    const bandwidth = cleanText([features["带宽"] ?? features.Bandwidth, features["流量"] ?? features.Traffic, features["转发"] ?? features["Port Forwarding"]].filter(Boolean).join(" / "));
    const route = features.IP ?? features.T ?? source.routeHint ?? null;
    const status = statusFromSnapshotStock(block.stockLabel);
    const statusLabel = status === "available" ? `快照: ${block.stockLabel}` : status === "unavailable" ? `快照: ${block.stockLabel}` : "快照: 未知";
    const price = extractAaitrPrice(bodyText);

    return baseRecord(source, fetchResult, {
      id: `${source.id}-reader-${readerPathSlug(sourcePageUrl, index)}`,
      name: block.name,
      region: features["位置"] ?? features.Location ?? source.regionHint ?? null,
      route,
      note: "第三方 Reader 快照；本轮未取得可解析的官方数据，详见尝试记录",
      hardware,
      bandwidth,
      price,
      priceValue: parsePriceValue(price),
      status,
      statusLabel,
      stockCount: null,
      sourceUrl: sourcePageUrl,
      orderUrl: null,
      evidence: `AaITR reader_snapshot parsed ${sourcePageUrl}; stock=${block.stockLabel}; no parseable official product data obtained; see attempts`,
      raw: {
        stockLabel: block.stockLabel,
        features,
        strategy: "reader_snapshot",
        sourcePageUrl,
        attempt
      }
    });
  });

  if (records.length === 0) throw new Error("AaITR Reader snapshot product blocks not found");
  return records;
}

function findChromeExecutable() {
  const candidates = [
    process.env.AAITR_CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean);
  return candidates.find((path) => existsSync(path)) ?? null;
}

async function renderWithChrome(source, targetUrl, chromeBin) {
  const timeoutMs = Number(source.browserProbe?.timeoutMs ?? 25000);
  const virtualTimeBudgetMs = Number(source.browserProbe?.virtualTimeBudgetMs ?? 12000);
  const { stdout } = await execFileAsync(
    chromeBin,
    [
      "--headless=new",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-sandbox",
      `--virtual-time-budget=${virtualTimeBudgetMs}`,
      "--dump-dom",
      targetUrl
    ],
    { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }
  );
  return {
    ok: true,
    statusCode: null,
    finalUrl: targetUrl,
    headers: {},
    fetchedAt: new Date().toISOString(),
    html: stdout,
    via: "headless_chrome"
  };
}

async function tryAaitrHttp(source, targetUrl, strategy, attempts) {
  const fetchResult = await fetchHtml(source, targetUrl, true);
  if (isAntiBotResult(fetchResult)) {
    const attempt = summarizeAttempt(strategy, targetUrl, fetchResult, "blocked", "anti-bot challenge");
    attempts.push(attempt);
    return { records: null, fetchResult };
  }
  if (!fetchResult.ok) {
    attempts.push(summarizeAttempt(strategy, targetUrl, fetchResult, "http_error", `HTTP ${fetchResult.statusCode}`));
    return { records: null, fetchResult };
  }

  try {
    const attempt = summarizeAttempt(strategy, targetUrl, fetchResult, "parsed", "product parser accepted page");
    const records = parseAaitrStorePage(source, fetchResult, strategy, attempt);
    attempts.push(attempt);
    return { records, fetchResult };
  } catch (error) {
    attempts.push(summarizeAttempt(strategy, targetUrl, fetchResult, "parse_error", error.message));
    return { records: null, fetchResult };
  }
}

async function discoverAaitrUrls(source, attempts) {
  const discovered = [];
  for (const targetUrl of source.discoveryUrls ?? []) {
    try {
      const fetchResult = await fetchHtml(source, targetUrl, true);
      if (isAntiBotResult(fetchResult)) {
        attempts.push(summarizeAttempt("discovery", targetUrl, fetchResult, "blocked", "anti-bot challenge"));
        continue;
      }
      if (!fetchResult.ok) {
        attempts.push(summarizeAttempt("discovery", targetUrl, fetchResult, "http_error", `HTTP ${fetchResult.statusCode}`));
        continue;
      }
      const urls = extractUrlsFromText(fetchResult.finalUrl ?? targetUrl, fetchResult.html);
      discovered.push(...urls.filter((url) => /\/store\/|cart\.php\?gid=/.test(url)));
      attempts.push(summarizeAttempt("discovery", targetUrl, fetchResult, "discovered", `${urls.length} AaITR URL(s) found`));
    } catch (error) {
      attempts.push(summarizeErrorAttempt("discovery", targetUrl, error));
    }
  }
  return orderedUniqueUrls(discovered);
}

async function tryAaitrReaderSnapshot(source, sourcePageUrl, attempts) {
  const targetUrl = readerTargetUrl(source, sourcePageUrl);
  const fetchResult = await fetchHtml(source, targetUrl);
  if (!fetchResult.ok) {
    attempts.push(summarizeAttempt("reader_snapshot", targetUrl, fetchResult, "http_error", `HTTP ${fetchResult.statusCode}`));
    return { records: null, fetchResult };
  }
  if (isAntiBotResult(fetchResult)) {
    attempts.push(summarizeAttempt("reader_snapshot", targetUrl, fetchResult, "blocked", "reader returned anti-bot content"));
    return { records: null, fetchResult };
  }

  try {
    const attempt = summarizeAttempt("reader_snapshot", targetUrl, fetchResult, "parsed", `third-party reader parsed ${sourcePageUrl}`);
    const records = parseAaitrReaderSnapshot(source, fetchResult, sourcePageUrl, attempt);
    attempts.push(attempt);
    return { records, fetchResult };
  } catch (error) {
    attempts.push(summarizeAttempt("reader_snapshot", targetUrl, fetchResult, "parse_error", error.message));
    return { records: null, fetchResult };
  }
}

async function monitorAaitrStore(source) {
  const attempts = [];
  const initialCandidates = orderedUniqueUrls([source.url, ...(source.fallbackUrls ?? [])]);

  for (const targetUrl of initialCandidates) {
    try {
      const result = await tryAaitrHttp(source, targetUrl, "direct_http", attempts);
      if (result.records?.length) return result.records.map((record) => ({ ...record, raw: { ...record.raw, attempts } }));
    } catch (error) {
      attempts.push(summarizeErrorAttempt("direct_http", targetUrl, error));
    }
  }

  const discoveredCandidates = (await discoverAaitrUrls(source, attempts)).filter((url) => !initialCandidates.includes(url));
  for (const targetUrl of discoveredCandidates) {
    try {
      const result = await tryAaitrHttp(source, targetUrl, "discovered_http", attempts);
      if (result.records?.length) return result.records.map((record) => ({ ...record, raw: { ...record.raw, attempts } }));
    } catch (error) {
      attempts.push(summarizeErrorAttempt("discovered_http", targetUrl, error));
    }
  }

  if (source.browserProbe?.enabled !== false) {
    const chromeBin = findChromeExecutable();
    const browserCandidates = orderedUniqueUrls([...initialCandidates, ...discoveredCandidates]).slice(0, Number(source.browserProbe?.maxUrls ?? 1));
    if (!chromeBin) {
      attempts.push({
        strategy: "headless_chrome",
        url: null,
        finalUrl: null,
        httpStatus: null,
        ok: false,
        via: "headless_chrome",
        bytes: 0,
        outcome: "skipped",
        note: "Chrome executable not found"
      });
    } else {
      for (const targetUrl of browserCandidates) {
        let fetchResult;
        try {
          fetchResult = await renderWithChrome(source, targetUrl, chromeBin);
          if (isAntiBotResult(fetchResult)) {
            attempts.push(summarizeAttempt("headless_chrome", targetUrl, fetchResult, "blocked", "rendered anti-bot challenge"));
            continue;
          }
          const attempt = summarizeAttempt("headless_chrome", targetUrl, fetchResult, "parsed", "rendered DOM parser accepted page");
          const records = parseAaitrStorePage(source, fetchResult, "headless_chrome", attempt);
          attempts.push(attempt);
          if (records.length) return records.map((record) => ({ ...record, raw: { ...record.raw, attempts } }));
        } catch (error) {
          // A completed DOM is an observation even when the product parser rejects it.
          attempts.push(fetchResult
            ? summarizeAttempt("headless_chrome", targetUrl, fetchResult, "parse_error", error.message)
            : summarizeErrorAttempt("headless_chrome", targetUrl, error));
        }
      }
    }
  }

  if (source.readerSnapshot?.enabled !== false) {
    const readerCandidates = orderedUniqueUrls(source.readerSnapshot?.urls?.length ? source.readerSnapshot.urls : [...initialCandidates, ...discoveredCandidates]);
    const readerRecords = [];
    for (const targetUrl of readerCandidates) {
      try {
        const result = await tryAaitrReaderSnapshot(source, targetUrl, attempts);
        if (result.records?.length) readerRecords.push(...result.records);
      } catch (error) {
        attempts.push(summarizeErrorAttempt("reader_snapshot", targetUrl, error));
      }
    }
    if (readerRecords.length) return readerRecords.map((record) => ({ ...record, raw: { ...record.raw, attempts } }));
  }

  // A Reader or discovery response describes that endpoint, not the official
  // product page. Keep all attempts, but attribute the terminal row only to
  // the catalog response supporting its classification.
  const catalog = attempts.filter(isCatalogAttempt);
  const blocked = catalog.findLast(({ outcome }) => outcome === "blocked");
  const observed = blocked ?? catalog.findLast((attempt) => attempt.fetchedAt);
  const response = observed && {
    fetchedAt: observed.fetchedAt, finalUrl: observed.finalUrl, statusCode: observed.httpStatus
  };
  if (blocked) {
    const reason = `AaITR official catalog returned an anti-bot challenge; see ${attempts.length} attempt(s)`;
    return [blockedRecord(source, response, reason, { raw: { attempts } })];
  }
  // Explain the same official observation used for the row's URL and time.
  // An HTTP or transport failure can occur before the product parser runs.
  const detail = observed?.outcome === "http_error"
    ? `AaITR official catalog returned HTTP ${observed.httpStatus}`
    : observed?.outcome === "parse_error"
      ? "AaITR official catalog response contained no parseable product data"
      : "AaITR monitoring obtained no official catalog response";
  const reason = `${detail}; see ${attempts.length} attempt(s)`;
  return [errorRecord(source, response, new Error(reason), { raw: { attempts } })];
}

async function monitorSource(source) {
  let fetchResult;
  try {
    if (source.adapter === "aaitr_store") return await monitorAaitrStore(source);

    fetchResult = await fetchHtml(source);
    if (source.adapter === "vircs_inertia_product" && new URL(fetchResult.finalUrl).host !== new URL(source.url).host) {
      return [errorRecord(source, fetchResult, new Error(`VIRCS redirected outside source host: ${source.url} -> ${fetchResult.finalUrl}`))];
    }

    if (fetchResult.headers?.["cf-mitigated"] === "challenge" || (!fetchResult.ok && isAntiBotResult(fetchResult))) {
      return [blockedRecord(source, fetchResult, `Provider returned anti-bot response with HTTP ${fetchResult.statusCode}`)];
    }

    if (!fetchResult.ok) {
      return [baseRecord(source, fetchResult, {
        name: `${source.provider} 监控源`,
        status: "error",
        statusLabel: `HTTP ${fetchResult.statusCode}`,
        price: null,
        priceValue: null,
        hardware: null,
        bandwidth: null,
        stockCount: null,
        orderUrl: null,
        evidence: `HTTP request failed with ${fetchResult.statusCode}`,
        error: `HTTP ${fetchResult.statusCode}`
      })];
    }

    if (source.adapter === "vircs_inertia_product") return parseVircs(source, fetchResult);
    if (source.adapter === "whmcs_group") return parseWhmcsGroup(source, fetchResult);
    if (source.adapter === "zlidc_product_wrap") {
      return parseZlidcProductWrap(source, fetchResult, fetchResult.fetchedAt, { cleanText, parsePriceValue, manualConfirmationPattern });
    }
    if (source.adapter === "lagom_product_list") {
      return parseLagomProductList(source, fetchResult, fetchResult.fetchedAt, { cleanText, nodeLines, parsePriceValue });
    }
    throw new Error(`Unsupported adapter: ${source.adapter}`);
  } catch (error) {
    return [errorRecord(source, fetchResult, error)];
  }
}

async function mapWithConcurrency(items, limit, mapper) {
  const out = [];
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      out[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const products = (await mapWithConcurrency(sources, monitorConcurrency, monitorSource)).flat().map(enrichProductSignals);
products.sort((a, b) => statusRank(a.status) - statusRank(b.status) || (a.priceValue ?? 999999) - (b.priceValue ?? 999999));

const summary = products.reduce(
  (acc, product) => {
    acc.total += 1;
    acc[product.status] = (acc[product.status] ?? 0) + 1;
    return acc;
  },
  { total: 0, available: 0, unavailable: 0, unknown: 0, blocked: 0, error: 0 }
);

const payload = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  sourceCount: sources.length,
  summary,
  products
};

if (products.length === 0) {
  throw new Error("Monitor produced zero records");
}

const errors = validateSnapshot(payload, sources);
if (errors.length) throw new Error(`Monitor snapshot failed validation:\n${errors.join("\n")}`);

// Stage on the destination filesystem: current readers keep the old file,
// and new readers can only open a complete generation.
mkdirSync("data", { recursive: true });
const stage = mkdtempSync("data/.resnode-");
try {
  const candidate = `${stage}/products.json`;
  writeFileSync(candidate, `${JSON.stringify(payload, null, 2)}\n`);
  renameSync(candidate, "data/products.json");
} finally {
  rmSync(stage, { recursive: true, force: true });
}
console.log(`Wrote data/products.json with ${products.length} records`);
console.log(JSON.stringify(summary));
