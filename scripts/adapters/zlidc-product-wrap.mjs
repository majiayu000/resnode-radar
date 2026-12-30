import { parse } from "node-html-parser";
import { whmcsCheckout } from "./whmcs-checkout.mjs";

// This catalog encodes the plan's advertised market in the title. Keep the
// configured fallback for other catalogs, new title formats and unknown codes.
const globalSeoRegions = new Map(Object.entries({
  US: "美国", NL: "荷兰", CA: "加拿大", UK: "英国", HK: "香港", DE: "德国",
  FR: "法国", KR: "韩国", ZA: "南非", ES: "西班牙", AT: "奥地利", DK: "丹麦",
  IL: "以色列", TW: "台湾", HU: "匈牙利", TR: "土耳其", AU: "澳大利亚", PL: "波兰",
  ID: "印度尼西亚", BG: "保加利亚", JP: "日本", BR: "巴西", IN: "印度", VN: "越南",
  TH: "泰国", MX: "墨西哥", MY: "马来西亚", IT: "意大利", SG: "新加坡", GR: "希腊"
}));

function zlidcRegion(source, name) {
  const fallback = source.regionHint ?? null;
  if (source.id !== "zlidc-globe-dual-isp-seo" || fallback !== "全球") return fallback;
  const code = /^([A-Z]{2})-ISP SEO(?:-\d+)?$/.exec(name)?.[1];
  return globalSeoRegions.get(code) ?? fallback;
}

function zlidcFeatureMap(card, cleanText) {
  const out = {};
  for (const li of card.querySelectorAll("li")) {
    const strong = li.querySelector("strong");
    const label = cleanText(strong?.text).replace(/[：:]+$/, "").trim();
    const value = cleanText(li.text.replace(strong?.text ?? "", ""));
    if (label && value) out[label] = value;
  }
  return out;
}

export function parseZlidcProductWrap(source, fetchResult, fetchedAt, helpers) {
  const { cleanText, parsePriceValue, manualConfirmationPattern } = helpers;
  const root = parse(fetchResult.html);
  const cards = root.querySelectorAll(".product-wrap-box");
  if (cards.length === 0) throw new Error("ZLIDC product-wrap cards not found");

  return cards.map((card, index) => {
    const name = cleanText(card.querySelector(".product-wrap-title")?.text);
    const price = cleanText(card.querySelector(".product-wrap-price")?.text);
    const { id, pid, orderUrl } = whmcsCheckout(card, fetchResult.finalUrl || source.url, source.id, index);
    const features = zlidcFeatureMap(card, cleanText);
    const hardware = features["Configuration(Only Linux)"] ?? features.Configuration ?? null;
    const bandwidth = features.Bandwidth ?? null;
    const route = features["IP Address ISP"] ?? source.routeHint ?? null;

    // A catalog-wide preorder caveat is not evidence about this individual plan.
    const confirmationLine = card.structuredText.split("\n").map(cleanText).find((line) => manualConfirmationPattern.test(line));

    return {
      id,
      sourceId: source.id,
      provider: source.provider,
      category: source.category,
      adapter: source.adapter,
      sourceUrl: source.url,
      finalUrl: fetchResult.finalUrl ?? source.url,
      fetchedAt,
      httpStatus: fetchResult.statusCode ?? null,
      region: zlidcRegion(source, name),
      route,
      name,
      note: confirmationLine ?? "ZLIDC SEO/ISP product page",
      hardware,
      bandwidth,
      price,
      priceValue: parsePriceValue(price),
      status: orderUrl ? "available" : "unknown",
      statusLabel: orderUrl ? "可订购" : "未知",
      stockCount: null,
      orderUrl,
      evidence: orderUrl ? `ZLIDC product-wrap order link found; pid=${pid}` : "ZLIDC product-wrap card found without order link",
      raw: {
        pid,
        features,
        sourceCardIndex: index
      }
    };
  });
}
