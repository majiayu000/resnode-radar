import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { recurringQuote } from "../price-quote.js";

const monitorPath = fileURLToPath(new URL("./monitor.mjs", import.meta.url));
const validatorPath = fileURLToPath(new URL("./validate-monitor-data.mjs", import.meta.url));
const sourceUrl = "https://www.yin-net.com/index.php?rp=/store/ispip-vps";
const prices = [10, 14, 22, 34];
const cores = [1, 2, 4, 8];
const card = ({ name, price = 10, cpu = "1核", href, stock = "", className = "product" }) => `
  <div class="${className}">
    <h3 class="package-title">${name}</h3>
    <div class="price-amount">$${price}.00 USD</div><div class="price-cycle">月繳</div>
    <ul class="package-features"><li>CPU: ${cpu}</li></ul>
    <p>${stock}</p>${href ? `<a href="${href}">Order</a>` : ""}
  </div>`;

function runMonitor(html, { finalUrl = sourceUrl, ...overrides } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "resnode-lagom-test-"));
  try {
    mkdirSync(join(dir, "monitor"));
    writeFileSync(join(dir, "monitor/sources.json"), JSON.stringify([{
      id: "yinnet-kr-dual-isp", provider: "YINNET", category: "home",
      adapter: "lagom_product_list", url: sourceUrl, ...overrides
    }]));
    writeFileSync(join(dir, "page.html"), html);
    writeFileSync(join(dir, "mock-fetch.mjs"), `
      import { readFileSync } from "node:fs";
      globalThis.fetch = async (url) => {
        if (String(url) !== ${JSON.stringify(overrides.url ?? sourceUrl)}) throw new Error("Unexpected offline request: " + url);
        const response = new Response(readFileSync("page.html", "utf8"));
        Object.defineProperty(response, "url", { value: ${JSON.stringify(finalUrl)} });
        return response;
      };
    `);
    execFileSync(process.execPath, ["--import", join(dir, "mock-fetch.mjs"), monitorPath], {
      cwd: dir, env: { ...process.env, MONITOR_FETCH_RETRIES: "0", MONITOR_CONCURRENCY: "1" }
    });
    execFileSync(process.execPath, [validatorPath], { cwd: dir });
    return JSON.parse(readFileSync(join(dir, "data/products.json"), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Names, prices, CPU counts and order routes from the eight YINNET rows in the
// 2026-09-29 checked-in snapshot; HTML reproduces the Lagom product-card shape.
for (const [region, label, group] of [["kr", "韓國", "krisp"], ["jp", "日本", "jpvsp-vps"]]) {
  test(`${region} distinct YINNET SKUs survive an id-keyed consumer`, () => {
    const plans = prices.map((price, index) => ({
      name: `${label}雙ISP| VPS ${["①", "②", "③", "④"][index]}`,
      price, cpu: `${cores[index]}核`, href: `/index.php?rp=/store/${group}/${region}isp${index + 1}`
    }));
    const { products, summary } = runMonitor(plans.map(card).join(""), { id: `yinnet-${region}-dual-isp` });
    const byId = new Map(products.map((product) => [product.id, product]));
    assert.equal(products.length, 4);
    assert.equal(byId.size, 4);
    assert.equal(summary.available, 4);
    plans.forEach((plan, index) => {
      const product = byId.get(`yinnet-${region}-dual-isp:store:${region}isp${index + 1}`);
      assert.ok(product);
      assert.equal(product.name, plan.name);
      assert.equal(product.priceValue, plan.price);
      assert.equal(product.hardware, plan.cpu);
      assert.equal(product.orderUrl, new URL(plan.href, sourceUrl).href);
      assert.equal(product.raw.sourceCardIndex, index);
      assert.equal(product.stockCount, null);
      assert.equal(product.statusLabel, "可订购入口");
      assert.equal(product.evidenceLevel.value, "official-order");
    });
  });
}

test("SKU identities remain stable when cards, names and prices change", () => {
  const plans = [1, 2].map((n) => ({ name: `雙ISP VPS ${n}`, href: `/index.php?rp=/store/krisp/krisp${n}` }));
  const before = runMonitor(plans.map(card).join("")).products;
  const after = runMonitor(plans.toReversed().map((plan) => card({ ...plan, name: "改名套餐", price: 50 })).join("")).products;
  assert.deepEqual(new Map(after.map((p) => [p.orderUrl, p.id])), new Map(before.map((p) => [p.orderUrl, p.id])));
});

test("relative direct store links and encoded rp links extract product paths", () => {
  const finalUrl = "https://www.yin-net.com/store/krisp/";
  const { products } = runMonitor([
    card({ name: "雙ISP VPS", href: "krisp1", className: "package" }),
    card({ name: "雙ISP VPS", href: "/index.php?rp=%2Fstore%2Fkrisp%2Fkrisp2%2F", className: "package" })
  ].join(""), { finalUrl });
  assert.deepEqual(products.map((p) => p.id), ["yinnet-kr-dual-isp:store:krisp1", "yinnet-kr-dual-isp:store:krisp2"]);
  assert.equal(products[0].orderUrl, "https://www.yin-net.com/store/krisp/krisp1");
  assert.ok(products.every((p) => p.finalUrl === finalUrl));
});

test("product path punctuation is retained rather than collapsed by the name slug", () => {
  const { products } = runMonitor(["plan-a", "plan_a"].map((slug) => card({ name: "同名 VPS", href: `/store/krisp/${slug}` })).join(""));
  assert.equal(new Map(products.map((p) => [p.id, p])).size, 2);
  assert.deepEqual(products.map((p) => p.id), ["yinnet-kr-dual-isp:store:plan-a", "yinnet-kr-dual-isp:store:plan_a"]);
});

test("route plan-2 and an unlinked Plan card keep separate identities", () => {
  const { products } = runMonitor([
    card({ name: "Routed plan", href: "/store/group/plan-2" }),
    card({ name: "Plan" })
  ].join(""));
  assert.equal(products.length, 2);
  assert.equal(new Map(products.map((p) => [p.id, p])).size, 2);
});

test("cart pid identities survive reordering, renaming and repricing", () => {
  const plans = [3, 4].map((pid) => ({ name: "中文 VPS", href: `/cart.php?a=add&amp;pid=${pid}` }));
  const before = runMonitor(plans.map(card).join("")).products;
  const reordered = runMonitor(plans.toReversed().map(card).join("")).products;
  const after = runMonitor(plans.toReversed().map((plan) => card({ ...plan, name: "Changed name", price: 50 })).join("")).products;
  assert.equal(new Set(before.map((p) => p.id)).size, 2);
  assert.deepEqual(new Map(reordered.map((p) => [p.orderUrl, p.id])), new Map(before.map((p) => [p.orderUrl, p.id])));
  assert.deepEqual(new Map(after.map((p) => [p.orderUrl, p.id])), new Map(before.map((p) => [p.orderUrl, p.id])));
});

test("unique fallback names keep their name IDs across insertion and reordering", () => {
  const plans = [{ name: "Basic", href: "/contact" }, { name: "Premium" }];
  const before = runMonitor(plans.map(card).join("")).products;
  const after = runMonitor([card({ name: "New plan" }), ...plans.toReversed().map(card)].join("")).products;
  for (const product of before) {
    assert.equal(product.id, `yinnet-kr-dual-isp-${product.name.toLowerCase()}`);
    assert.equal(after.find((p) => p.name === product.name).id, product.id);
  }
});

test("store, pid and fallback names cannot alias each other's identities", () => {
  const plans = [
    { name: "Routed", href: "/store/group/pid-3" },
    { name: "Cart", href: "/cart.php?a=add&amp;pid=3" },
    { name: "pid 3" },
    { name: "store pid 3" },
    { name: "Plan ①" },
    { name: "Plan ②" },
    { name: "Plan 5" },
    { name: "純中文" }
  ];
  const before = runMonitor(plans.map(card).join("")).products;
  const after = runMonitor(plans.toReversed().map(card).join("")).products;
  for (const products of [before, after]) {
    assert.equal(products.length, plans.length);
    assert.equal(new Map(products.map((p) => [p.id, p])).size, plans.length);
  }
  for (const name of ["Routed", "Cart", "pid 3", "store pid 3", "Plan 5"]) {
    assert.equal(after.find((p) => p.name === name).id, before.find((p) => p.name === name).id);
  }
});

test("colliding fallback names and cart links keep distinct IDs and stock evidence", () => {
  const { products } = runMonitor([
    card({ name: "中文 VPS ①", stock: "Sold Out" }),
    card({ name: "中文 VPS ②" }),
    card({ name: "純中文" }),
    card({ name: "純中文" }),
    card({ name: "中文 VPS ③", href: "/cart.php?a=add&amp;pid=3" }),
    card({ name: "中文 VPS ④", href: "/cart.php?a=add&amp;pid=4" })
  ].join(""));
  assert.equal(new Set(products.map((p) => p.id)).size, 6);
  assert.equal(products.find((p) => p.name === "中文 VPS ①").status, "unavailable");
  assert.equal(products.find((p) => p.name === "中文 VPS ①").stockCount, 0);
  assert.equal(products.find((p) => p.name === "中文 VPS ②").status, "unknown");
  assert.equal(products.find((p) => p.name === "中文 VPS ②").stockCount, null);
});

test("missing cards and unpriced cards retain visible parser errors", () => {
  for (const html of ["No product cards", '<div class="product"><h3>Unpriced VPS</h3></div>']) {
    const { products, summary } = runMonitor(html);
    assert.equal(products.length, 1);
    assert.equal(products[0].status, "error");
    assert.equal(products[0].stockCount, null);
    assert.match(products[0].error, /Lagom product cards/);
    assert.equal(summary.error, 1);
  }
});

// The checked-in YINNET cards carry these Traditional Chinese labels in
// raw.features. Check the same public fields that the inventory table uses.
for (const [format, specs] of [
  ["label first", ["內存：1GB", "硬盤：10GB", "帶寬：100Mbps"]],
  ["value first", ["1GB 內存", "10GB 硬盤", "100Mbps 帶寬"]]
]) {
  test(`Lagom preserves Traditional Chinese hardware and bandwidth (${format})`, () => {
    const html = card({ name: "Synthetic plan", href: "/store/offline/basic" })
      .replace("</ul>", [...specs, "流量：1000GB", "IP：1 IPv4"].map((line) => `<li>${line}</li>`).join("") + "</ul>");
    const { products } = runMonitor(html);
    assert.equal(products.length, 1);
    const [product] = products;
    assert.deepEqual([product.hardware, product.bandwidth], ["1核 / 1GB / 10GB", "100Mbps / 1000GB / 1 IPv4"]);
    assert.equal(product.raw.features["內存"], "1GB");
    assert.equal(product.raw.features["硬盤"], "10GB");
    assert.equal(product.raw.features["帶寬"], "100Mbps");
  });
}

test("Lagom maps English feature labels regardless of case while retaining their source spelling", () => {
  const html = card({ name: "Offline fixture", href: "/store/offline/fixture" })
    .replace("<li>CPU: 1核</li>", [
      "cpu: 2 cores", "4 GiB ram", "STORAGE: 40 GB", "250 Mbps bAnDwIdTh",
      "Monthly transfer: 2 TB", "ip: 1 address"
    ].map((line) => `<li>${line}</li>`).join(""));
  const { products: [product] } = runMonitor(html);
  assert.deepEqual([product.hardware, product.bandwidth], [
    "2 cores / 4 GiB / 40 GB", "250 Mbps / 2 TB / 1 address"
  ]);
  assert.equal(product.raw.features.cpu, "2 cores");
  assert.equal(product.raw.features.bAnDwIdTh, "250 Mbps");
  assert.equal(product.raw.features["Monthly transfer"], "2 TB");
});

test("Lagom publishes each card's labeled route ahead of the catalog hint", () => {
  const catalog = "https://example.invalid/catalog";
  const source = { url: catalog, finalUrl: catalog, routeHint: "双 ISP 住宅 IP", regionHint: "日本" };
  const cases = [
    ["Traditional", "線路：國際綫路", "國際綫路"],
    ["Simplified", "线路：联通回程", "联通回程"],
    ["Variant", "綫路：直連", "直連"],
    ["No route", "存储类型：SSD", source.routeHint]
  ];
  const html = cases.map(([name, feature]) =>
    card({ name }).replace("</ul>", `<li>${feature}</li></ul>`)
  ).join("");
  const { products } = runMonitor(html, source);
  assert.deepEqual(products.map(({ name, route, region }) => [name, route, region]),
    cases.map(([name, , route]) => [name, route, source.regionHint]));
  assert.equal(products[0].raw.features["線路"], "國際綫路");
});

test("ZoroCloud's legacy 4837 catalog uses each card's carrier evidence", () => {
  const sources = JSON.parse(readFileSync(new URL("../monitor/sources.json", import.meta.url), "utf8"));
  const source = sources.find(({ id }) => id === "zoro-us-4837-isp");
  assert.ok(source);
  // The checked-in UK-9929 cards report these three routes despite the old catalog slug.
  const routes = ["电信：回程 9929｜英国", "联通：双程 9929｜英国", "移动：回程 9929｜英国"];
  const cases = [
    ["uk-9929-plus", routes, "英国"],
    ["alternate", ["电信：直连|日本", "联通：直连|日本"], "日本"],
    ["conflict", ["电信：直连｜英国", "联通：直连｜日本"], null],
    ["partial", ["电信：直连｜英国", "联通：直连"], null],
    ["without-carriers", [], null]
  ];
  const html = cases.map(([slug, lines]) =>
    card({ name: slug.toUpperCase(), className: "package", href: `/store/isp-4837/${slug}` })
      .replace("</ul>", lines.map((line) => `<li>${line}</li>`).join("") + "</ul>")
  ).join("");
  const { products } = runMonitor(html, { ...source, finalUrl: source.url });
  assert.equal(products.length, cases.length);
  for (const [slug, lines, region] of cases) {
    const product = products.find(({ id }) => id === `${source.id}:store:${slug}`);
    assert.ok(product, slug);
    assert.equal(product.region, region, slug);
    assert.equal(product.route, lines.join(" / ") || null, slug);
  }
});

test("a positive Lagom stock count passes publication without an order link", () => {
  const { products, summary } = runMonitor(card({ name: "Counted plan", stock: "3 可用" }));
  const [plan] = products;
  assert.equal(summary.available, 1);
  assert.equal(plan.status, "available");
  assert.equal(plan.stockCount, 3);
  assert.equal(plan.evidenceLevel.value, "stock-count");
  assert.equal(plan.orderUrl, null);
});

test("Lagom retains unpriced plans with explicit stock evidence", () => {
  const unpriced = [
    card({ name: "Unpriced available", stock: "3 可用" }),
    card({ name: "Unpriced sold out", stock: "Sold Out" })
  ].map((html) => html.replace(/<div class="price-amount">[^<]*<\/div><div class="price-cycle">[^<]*<\/div>/, ""));
  const priced = card({ name: "Priced plan", href: "/cart.php?a=add&amp;pid=7" });
  const navigation = '<div class="product"><h3>Browse catalog</h3><a href="/index.php?rp=/store/ispip-vps">Order</a></div>';
  for (const html of [unpriced[0], unpriced[1], [priced, ...unpriced, navigation].join("")]) {
    const { products, summary } = runMonitor(html);
    const mixed = html.includes("Priced plan");
    assert.equal(products.length, mixed ? 3 : 1);
    assert.equal(summary.error, 0);
    assert.equal(summary.available, mixed ? 2 : Number(html === unpriced[0]));
    assert.equal(summary.unavailable, mixed ? 1 : Number(html === unpriced[1]));
    for (const [name, status, stockCount, level] of [
      ["Unpriced available", "available", 3, "stock-count"],
      ["Unpriced sold out", "unavailable", 0, "unavailable"]
    ]) {
      if (!html.includes(name)) continue;
      const plan = products.find((row) => row.name === name);
      assert.ok(plan, name);
      assert.equal(plan.status, status);
      assert.equal(plan.stockCount, stockCount);
      assert.equal(plan.price, null);
      assert.equal(plan.priceValue, null);
      assert.equal(plan.orderUrl, null);
      assert.equal(plan.evidenceLevel.value, level);
      assert.ok(plan.riskTags.some((tag) => tag.value === "price-missing"));
    }
    if (mixed) {
      assert.equal(products.find((row) => row.name === "Priced plan").priceValue, 10);
      assert.ok(!products.some((row) => row.name === "Browse catalog"));
    }
  }
});

test("a priced catalog card alone is not evidence of an official order entry", () => {
  const { products } = runMonitor([
    card({ name: "Catalog only" }),
    card({ name: "Checkout linked", href: "/cart.php?a=add&amp;pid=7" })
  ].join(""));
  const catalog = products.find((row) => row.name === "Catalog only");
  const checkout = products.find((row) => row.name === "Checkout linked");
  assert.equal(catalog.status, "unknown");
  assert.equal(catalog.orderUrl, null);
  assert.match(catalog.evidence, /official page; stock=not stated; order=no/);
  assert.equal(catalog.evidenceLevel.value, "unverified");
  assert.equal(checkout.evidenceLevel.value, "official-order");
});

test("Lagom inventory reads the entire grouped stock count, not its trailing digits", () => {
  const cases = [
    ["1,000", 1000], ["1,234", 1234], ["12,345,678", 12345678], ["5，001", 5001],
    ["99", 99], ["+25", 25], ["0", 0], ["1,00", null], ["1.5", null], ["-1", null], ["9007199254740992", null]
  ];
  const { products, summary } = runMonitor(cases.map(([display], i) =>
    card({ name: `Plan ${i}`, stock: `${display} 可用` })
  ).join(""));
  assert.equal(products.length, cases.length);
  for (const [i, [display, count]] of cases.entries()) {
    const plan = products.find(({ name }) => name === `Plan ${i}`);
    assert.equal(plan.stockCount, count, display);
    assert.equal(plan.status, count === null ? "unknown" : count > 0 ? "available" : "unavailable", display);
    assert.equal(plan.evidenceLevel.value, count === null ? "unverified" : count > 0 ? "stock-count" : "unavailable", display);
  }
  assert.equal(summary.available, 6);
  assert.equal(summary.unavailable, 1);
  assert.equal(summary.unknown, 4);
});

test("Lagom prices retain the quoted billing cycle without borrowing transfer periods", () => {
  const cases = [
    ["Inline", '<span class="price-amount">起 $10.00 USD 月繳</span>', "起 $10.00 USD/月繳"],
    ["Annual", '<span class="price-amount">$10.00 USD / Annually</span>', "$10.00 USD/Annually"],
    ["Separate", '<div class="price-amount">$10.00 USD</div><div>月缴</div>', "$10.00 USD/月缴"],
    ["Traffic", '<div class="price-amount">$10.00 USD</div><div>每月流量：1TB</div>', "$10.00 USD"],
    ["Unspecified", '<div class="price-amount">$10.00 USD</div>', "$10.00 USD"],
    ["Dedicated", '<div class="price-amount">$10.00 USD</div><div class="price-cycle">半年繳</div>', "$10.00 USD/半年繳"]
  ];
  const { products } = runMonitor(cases.map(([name, markup]) =>
    `<div class="product"><h3>${name}</h3>${markup}</div>`
  ).join(""));
  assert.equal(products.length, cases.length);
  for (const [name, , price] of cases) {
    const product = products.find((row) => row.name === name);
    assert.equal(product.price, price, name);
    assert.equal(product.priceValue, 10, name);
  }
});

test("Lagom heading counts stay in stock evidence, not names or fallback IDs", () => {
  for (const [badge, count] of [["6 可用", 6], ["0 可用", 0], ["1,000 可用", 1000]]) {
    const [plan] = runMonitor(card({ name: `UK-ISP-A <span>${badge}</span>` })).products;
    assert.equal(plan.name, "UK-ISP-A");
    assert.equal(plan.id, "yinnet-kr-dual-isp-uk-isp-a");
    assert.equal(plan.stockCount, count);
    assert.equal(plan.status, count ? "available" : "unavailable");
    assert.equal(plan.statusLabel, `${count} 可用`);
    assert.ok(!plan.note?.includes("UK-ISP-A"));
  }

  const names = ["Plan 6", "Plan 6 可用 zones", "Plan 1,00 可用", "Plan IPv6 可用"];
  const { products } = runMonitor(names.map((name) => card({ name })).join(""));
  assert.deepEqual(products.map((plan) => plan.name).sort(), names.toSorted());
});

// A shared uplink does not mean the plan shares its IP address. Exercise the
// published Lagom shape, where bandwidth and IP become one display string.
test("NAT/shared tags distinguish shared IP addresses from shared plan resources", () => {
  const cases = [
    ["HiNet VDS", "600M共享", "独享1个 台湾原生", false],
    ["Shared CPU VPS", "Shared bandwidth", "Dedicated IPv4", false],
    ["独享 IP 共享带宽 VPS", "1Gbps", "独享 IPv4", false],
    ["Unshared VPS", "100Mbps", "Dedicated IPv4", false],
    ["VPS A", "100Mbps", "共享1 IPv4", true],
    ["VPS B", "100Mbps", "Shared public IPv4", true],
    ["VPS C", "100Mbps", "IPv4（共享）", true],
    ["VPS D", "100Mbps", "Shared", true],
    ["CGNAT VPS", "100Mbps", "IPv6", true]
  ];
  const html = cases.map(([name, bandwidth, ip], i) => `
    <div class="product"><h3>${name}</h3><div class="price">$10</div>
      <ul><li>带宽：${bandwidth}</li><li>IP：${ip}</li></ul>
      <a href="/store/group/plan-${i}">Order</a>
    </div>`).join("");
  const { products } = runMonitor(html);
  assert.equal(products.length, cases.length);
  for (const [name, bandwidth, ip, expected] of cases) {
    const row = products.find((p) => p.name === name);
    assert.equal(row.bandwidth, `${bandwidth} / ${ip}`);
    assert.equal(row.riskTags.some((tag) => tag.value === "nat-shared"), expected, name);
  }
});

test("Lagom availability of IPv4 or IPv6 is not a plan stock count", () => {
  const plans = [
    { name: "Plan IPv6 可用" },
    { name: "Empty", ip: "IPv4 可用", stock: "Sold Out" },
    { name: "Counted", ip: "IPv6 可用", stock: "库存：1,234 可用" },
    { name: "Linked", ip: "IPv6 可用", href: "/store/group/linked" }
  ];
  const { products, summary } = runMonitor(plans.map(({ ip, ...plan }) => {
    const html = card(plan);
    return ip ? html.replace("</ul>", `<li>网络：${ip}</li></ul>`) : html;
  }).join(""));
  assert.deepEqual(Object.fromEntries(products.map((p) => [p.name, [p.status, p.stockCount, p.evidenceLevel.value]])), {
    "Plan IPv6 可用": ["unknown", null, "unverified"],
    Empty: ["unavailable", 0, "unavailable"],
    Counted: ["available", 1234, "stock-count"],
    Linked: ["available", null, "official-order"]
  });
  assert.deepEqual([summary.available, summary.unavailable, summary.unknown], [2, 1, 1]);
});

test("Lagom price labels distinguish advertised starting prices from fixed quotes", () => {
  const cases = [
    ["Prefix", '<div>起 <span class="price-amount">$10.00 USD</span> 月繳</div>', "起 $10.00 USD/月繳"],
    ["English", '<div>Starting at $10.00 USD</div><div class="price-cycle">Monthly</div>', "Starting at $10.00 USD/Monthly"],
    ["Suffix", '<div class="price-amount">￥10.00 起/月</div>', "￥10.00 起/月"],
    ["Exact", '<div>配置从低到高</div><div class="price-amount">$10.00 USD</div><div>Monthly</div>', "$10.00 USD/Monthly"],
    ["Unrelated", '<p>Bandwidth starts from 1 Gbps</p><div class="price-amount">$10.00 USD</div>', "$10.00 USD"]
  ];
  const { products } = runMonitor(cases.map(([name, markup]) =>
    `<div class="product"><h3>${name}</h3>${markup}</div>`
  ).join(""));
  assert.equal(products.length, cases.length);
  for (const [name, , expected] of cases) {
    const product = products.find((row) => row.name === name);
    assert.equal(product.price, expected, name);
    assert.equal(product.priceValue, 10, name);
  }
});

test("Lagom preserves the invoice currency when grouping recurring quotes", () => {
  const cases = [
    ["Hong Kong", "$120 HKD", "$120 HKD/Quarterly", "HKD"],
    ["Singapore", "$15 SGD", "$15 SGD/Quarterly", "SGD"],
    ["Australia", "$0 AUD", "$0 AUD/Quarterly", "AUD"],
    ["New Zealand", "$30 NZD", "$30 NZD/Quarterly", "NZD"],
    ["Taiwan", "$90 TWD", "$90 TWD/Quarterly", "TWD"],
    ["Japan", "￥300 JPY", "￥300 JPY/Quarterly", "JPY"],
    ["Euro", "€24 EUR", "€24 EUR/Quarterly", "EUR"],
    ["Pound", "£18 GBP", "£18 GBP/Quarterly", "GBP"],
    ["Conflict", "$12 EUR", "$12 EUR/Quarterly", null],
    ["Surcharge", "$120 HKD + 40 HKD setup fee", "$120 HKD + 40 HKD setup fee/Quarterly", null],
    ["Original dollar", "$12 USD", "$12 USD/Quarterly", "USD"],
    ["No code", "$12", "$12/Quarterly", "~$:fixture"]
  ];
  const { products } = runMonitor(cases.map(([name, quote]) =>
    '<div class="product"><h3>' + name + '</h3><div class="price-amount">' + quote +
    '</div><div class="price-cycle">Quarterly</div></div>').join(""), { id: "fixture" });
  for (const [name, , price, group] of cases) {
    const row = products.find((item) => item.name === name);
    assert.equal(row?.price, price, name);
    assert.equal(recurringQuote(row, row.priceValue)?.group ?? null, group, name);
  }
});

test("Lagom keeps live ranges and additional charges out of fixed monthly quotes", () => {
  const cases = [
    ["Range", '<div class="price-amount">$12 USD – $120 USD</div><div class="price-cycle">Annually</div>', "$12 USD – $120 USD/Annually", 12, null],
    ["Bare upper", '<div class="price-amount">$12 USD–120</div><div class="price-cycle">Annually</div>', "$12 USD–120/Annually", 12, null],
    ["Inline range", '<div class="price-amount">$12 USD to $120 USD / Annually</div>', "$12 USD to $120 USD / Annually", 12, null],
    ["Extra fee", '<div class="price-amount">$12 USD + $60 USD setup fee</div><div class="price-cycle">Annually</div>', "$12 USD + $60 USD setup fee/Annually", 12, null],
    ["Fee after cycle", '<div class="price-amount">$12 USD / Annually + 60 USD setup fee</div><div class="price-cycle">Annually</div>', "$12 USD / Annually + 60 USD setup fee", 12, null],
    ["Fee after singular cycle", '<div class="price-amount">$12 USD / month + 60 USD setup fee</div><div class="price-cycle">month</div>', "$12 USD / month + 60 USD setup fee", 12, null],
    ["Range with singular cycle", '<div class="price-amount">$12 USD – 24 / quarter</div><div class="price-cycle">quarter</div>', "$12 USD – 24 / quarter", 12, null],
    ["Inline year", '<div class="price-amount">$12 USD / year</div>', "$12 USD/year", 12, 1],
    ["Inline quarter", '<div class="price-amount">$12 USD / 季度</div>', "$12 USD/季度", 12, 4],
    ["Inline half year", '<div class="price-amount">$12 USD / 每半年</div>', "$12 USD/每半年", 12, 2],
    ["Transfer allowance", '<div class="price-amount">$12 USD / monthly transfer</div>', "$12 USD", 12, null],
    ["Starting", '<div class="price-amount">Starting at $12 USD</div><div class="price-cycle">Annually</div>', "Starting at $12 USD/Annually", 12, null],
    ["Discount", '<div class="price"><del>$120 USD</del><ins>$12 USD / Annually</ins></div>', "$12 USD/Annually", 12, 1],
    ["Regular grouped", '<div class="price-amount">$1,200.00 USD</div><div class="price-cycle">Annually</div>', "$1,200.00 USD/Annually", 1200, 100],
    ["Regular quarterly", '<div class="price-amount">$36.00 USD / Quarterly</div>', "$36.00 USD/Quarterly", 36, 12],
    ["Free", '<div class="price-amount">$0 USD</div><div class="price-cycle">Annually</div>', "$0 USD/Annually", 0, 0],
    ["Adjacent nonprice range", '<div class="price-amount">$12 USD – 10 Gbps</div><div class="price-cycle">Annually</div>', "$12 USD/Annually", 12, 1],
    ["Unrelated", '<div class="price-amount">$12 USD</div><div class="price-cycle">Annually</div><p>Bandwidth: 1–10 Gbps</p>', "$12 USD/Annually", 12, 1]
  ];
  const { products } = runMonitor(cases.map(([name, markup]) =>
    `<div class="product"><h3>${name}</h3>${markup}</div>`
  ).join(""));
  assert.equal(products.length, cases.length);
  for (const [name, , expected, amount, monthly] of cases) {
    const product = products.find((row) => row.name === name);
    assert.equal(product.price, expected, name);
    assert.equal(product.priceValue, amount, name);
    assert.equal(recurringQuote(product, product.priceValue)?.monthly ?? null, monthly, name);
  }
});

test("disabled Lagom links preserve plan identity without advertising checkout", () => {
  const catalog = "https://example.invalid/catalog";
  const source = { id: "offline", provider: "Synthetic", url: catalog, finalUrl: catalog };
  const fixtures = [
    ["Class", "", '<a class="btn disabled" href="/store/test/class">Order</a>'],
    ["Attribute", "", '<a disabled href="/cart.php?a=add&amp;pid=42">Order</a>'],
    ["ARIA", "", '<a aria-disabled=" TRUE " href="/store/test/aria">Order</a>'],
    ["Positive stock", "3 可用", '<a class="disabled" href="/store/test/positive">Order</a>'],
    ["Sold out", "Sold Out", '<a disabled href="/store/test/sold">Order</a>'],
    ["Alternative", "", '<a aria-disabled="true" href="/store/test/old">Order</a><a aria-disabled="false" href="/store/test/open">Order</a>'],
    ["No link", "", ""]
  ];
  const { products, summary } = runMonitor(fixtures.map(([name, stock, links]) =>
    `<div class="product"><h3 class="package-title">${name}</h3><div class="price-amount">$10 USD</div><p>${stock}</p>${links}</div>`
  ).join(""), source);
  const rows = new Map(products.map((p) => [p.name, p]));
  for (const [name, id] of [["Class", "offline:store:class"], ["Attribute", "offline:pid:42"], ["ARIA", "offline:store:aria"], ["No link", "offline-no-link"]]) {
    const row = rows.get(name);
    assert.equal(row.id, id);
    assert.equal(row.status, "unknown", name);
    assert.equal(row.stockCount, null);
    assert.equal(row.orderUrl, null);
    assert.equal(row.evidenceLevel.value, "unverified");
    assert.ok(!row.riskTags.some((tag) => tag.value === "order-only"));
  }
  for (const [name, status, count, badge] of [["Positive stock", "available", 3, "stock-count"], ["Sold out", "unavailable", 0, "unavailable"]]) {
    const row = rows.get(name);
    assert.deepEqual([row.status, row.stockCount, row.evidenceLevel.value, row.orderUrl], [status, count, badge, null]);
  }
  const open = rows.get("Alternative");
  assert.deepEqual([open.id, open.orderUrl, open.evidenceLevel.value], ["offline:store:open", new URL("/store/test/open", catalog).href, "official-order"]);
  assert.deepEqual([summary.total, summary.unknown, summary.available, summary.unavailable], [7, 4, 2, 1]);
});

test("Lagom quotes exclude prices and billing cycles marked as obsolete", () => {
  const catalog = "https://example.invalid/catalog";
  const cases = [
    ["Discount", '<div class="price"><del>$30 USD</del> <ins>From $12 USD / Monthly</ins></div>', "From $12 USD/Monthly", 12],
    ["Standalone", '<div><s>￥99 起/年</s></div><div>￥39/月</div>', "￥39/月", 39],
    ["Separate nodes", '<div class="price">Was: <del>$25 USD</del></div><div class="price">Now: $8 USD / Monthly</div>', "$8 USD/Monthly", 8],
    ["Same amount", '<del><div class="price-amount">$12 USD</div><div class="price-cycle">Annually</div></del><div class="price-amount">$12 USD</div><div>Monthly</div>', "$12 USD/Monthly", 12],
    ["Free", '<div class="price"><s>$10</s> <ins>$0</ins></div>', "$0", 0],
    ["Regular", '<div class="price-amount">$15 USD</div><div class="price-cycle">Quarterly</div>', "$15 USD/Quarterly", 15]
  ];
  const obsoleteOnly = '<div class="product"><h3>Retired quote</h3><div class="price"><del>$20 USD</del></div></div>';
  const { products } = runMonitor(cases.map(([name, markup]) =>
    `<div class="product"><h3>${name}</h3>${markup}</div>`
  ).join("") + obsoleteOnly, { id: "offline", provider: "Synthetic", url: catalog, finalUrl: catalog });
  const rows = Object.fromEntries(products.map(({ name, price, priceValue }) => [name, [price, priceValue]]));
  assert.deepEqual(rows, Object.fromEntries(cases.map(([name, , price, amount]) => [name, [price, amount]])));
  assert.doesNotMatch(products.find((row) => row.name === "Discount").note, /\$30/);
});

test("Lagom ignores links to its known catalog but retains genuine order paths", () => {
  const catalog = "https://example.invalid/billing/index.php?rp=/store/previous";
  const finalUrl = "https://example.invalid/billing/store/current/";
  const cases = [
    ["Observed", "", '<a href="/billing/store/current/">All plans</a>', null, null, "unknown", "offline-observed"],
    ["Configured", "", '<a href="/billing/index.php?rp=%2Fstore%2Fprevious">Order</a>', null, null, "unknown", "offline-configured"],
    ["Alternate encoding", "", '<a href="/billing/index.php?rp=%2Fstore%2Fcurrent%2F">Order</a>', null, null, "unknown", "offline-alternate-encoding"],
    ["Alternate pretty path", "", '<a href="/billing/index.php/store/previous">All plans</a>', null, null, "unknown", "offline-alternate-pretty-path"],
    ["Catalog then plan", "", '<a href="/billing/store/current">Order</a><a href="/billing/store/current/standard">Order</a>', "/billing/store/current/standard", null, "available", "offline:store:standard"],
    ["Counted", "3 可用", '<a href="/billing/store/current/">All plans</a>', null, 3, "available", "offline-counted"],
    ["One segment", "", '<a href="/billing/store/promo">Order</a>', "/billing/store/promo", null, "available", "offline-one-segment"],
    ["Other store", "", '<a href="/second/store/current">Order</a>', "/second/store/current", null, "available", "offline-other-store"],
    ["Cart", "", '<a href="/billing/cart.php?a=add&amp;pid=12">Order</a>', "/billing/cart.php?a=add&pid=12", null, "available", "offline:pid:12"],
    ["Order query", "", '<a href="/billing/store/current?a=add&amp;pid=13">Order</a>', "/billing/store/current?a=add&pid=13", null, "available", "offline:pid:13"],
    ["View cart", "", '<a href="/billing/cart.php?lang=en&amp;a=view">Order</a>', null, null, "unknown", "offline-view-cart"],
    ["Encoded view", "", '<a href="/billing/cart.php?%61=%76iew">Order</a>', null, null, "unknown", "offline-encoded-view"],
    ["View then add", "", '<a href="/billing/cart.php?lang=en&amp;a=view">Order</a><a href="/billing/cart.php?pid=14&amp;a=add">Order</a>', "/billing/cart.php?pid=14&a=add", null, "available", "offline:pid:14"],
    ["Return path", "", '<a href="/billing/cart.php?a=add&amp;pid=15&amp;return=/cart.php?a=view">Order</a>', "/billing/cart.php?a=add&pid=15&return=/cart.php?a=view", null, "available", "offline:pid:15"],
    ["Empty", "", "", null, null, "unknown", "offline-empty"]
  ];
  const { products, summary } = runMonitor(cases.map(([name, stock, links]) =>
    `<div class="product"><h3 class="package-title">${name}</h3><div class="price-amount">$10 USD</div><p>${stock}</p>${links}</div>`
  ).join(""), { id: "offline", provider: "Synthetic", url: catalog, finalUrl });
  assert.equal(products.length, cases.length);
  const rows = new Map(products.map((p) => [p.name, p]));
  for (const [name, , , path, stock, status, id] of cases) {
    const row = rows.get(name);
    const expectedUrl = path === null ? null : new URL(path, finalUrl).href;
    const badge = stock !== null ? "stock-count" : path ? "official-order" : "unverified";
    assert.deepEqual([row.orderUrl, row.stockCount, row.status, row.id, row.evidenceLevel.value],
      [expectedUrl, stock, status, id, badge], name);
    assert.equal(row.riskTags.some((tag) => tag.value === "order-only"), Boolean(expectedUrl) && stock === null, name);
  }
  assert.deepEqual([summary.total, summary.available, summary.unknown], [15, 8, 7]);
});

test("explicit compound Lagom fields do not replace CPU, disk, bandwidth or IP quantities", () => {
  const rows = [
    ["Extended first", ["CPU Model: EPYC", "Storage Type：NVMe", "Bandwidth Policy: unmetered", "IPv4: one", "IPv6: /64", "CPU: 4 vCPU", "Storage: 80 GB", "Bandwidth: 1 Gbps", "IP: 2 addresses"], "4 vCPU / 80 GB", "1 Gbps / 2 addresses"],
    ["Extended only", ["CPU Model: EPYC", "Storage Type：NVMe", "Bandwidth Policy: unmetered", "IPv4: one", "IPv6: /64"], "", ""],
    ["Base first", ["cpu: 2 vCPU", "Storage: 20 GB", "CPU Model: EPYC", "Storage Type：NVMe", "IP：2001:db8::1"], "2 vCPU / 20 GB", "2001:db8::1"],
    ["Legacy", ["CPU4核", "4 GiB RAM", "硬盤：40GB", "250 Mbps bAnDwIdTh", "Monthly Transfer: 2 TB", "IP fe80::1"], "4核 / 4 GiB / 40GB", "250 Mbps / 2 TB / fe80::1"]
  ];
  const html = rows.map(([name, features]) => card({ name }).replace("<li>CPU: 1核</li>",
    features.map((value) => `<li>${value}</li>`).join(""))).join("");
  const { products } = runMonitor(html);
  for (const [name, , hardware, bandwidth] of rows) {
    const row = products.find((item) => item.name === name);
    assert.deepEqual([row.hardware, row.bandwidth], [hardware, bandwidth]);
    assert.deepEqual([row.status, row.stockCount, row.orderUrl], ["unknown", null, null]);
  }
  const first = products.find((item) => item.name === "Extended first");
  assert.deepEqual([first.raw.features["CPU Model"], first.raw.features["Storage Type"],
    first.raw.features["Bandwidth Policy"], first.raw.features.IPv4, first.raw.features.IPv6],
  ["EPYC", "NVMe", "unmetered", "one", "/64"]);
});

test("Lagom availability ignores stock labels withdrawn with del or s", () => {
  const cases = [
    ["Changed A", "<del>8 可用</del> <ins>售罄</ins>", null, "unavailable", 0, "unavailable"],
    ["Changed B", "<s>Sold Out</s> <ins>4 可用</ins>", null, "available", 4, "stock-count"],
    ["Withdrawn quantity", "<del><b>8 可用</b></del>", null, "unknown", null, "unverified"],
    ["Order only", "<s>Sold Out</s>", "/cart.php?a=add&amp;pid=7", "available", null, "official-order"],
    ["Unchanged", "3 可用", null, "available", 3, "stock-count"]
  ];
  const { products, summary } = runMonitor(cases.map(([name, stock, href]) => card({ name, stock, href })).join(""));
  assert.deepEqual(summary, { total: 5, available: 3, unavailable: 1, unknown: 1, blocked: 0, error: 0 });
  for (const [name, , , status, count, badge] of cases) {
    const row = products.find((p) => p.name === name);
    assert.deepEqual([row?.status, row?.stockCount, row?.evidenceLevel.value], [status, count, badge], name);
  }
});

test("non-web and malformed order links do not hide or qualify Lagom plans", () => {
  const base = "https://catalog.example.invalid/store/group/";
  const email = '<a href="mailto:orders@example.invalid">Order by email</a>';
  const broken = '<a href="https://[">Order</a>';
  const web = '<a href="live">Order</a>';
  const cases = [
    ["Email", "", email, "unknown", null, null, "unverified"],
    ["Broken", "", broken, "unknown", null, null, "unverified"],
    ["Alternative", "", email + broken + web, "available", null, base + "live", "official-order"],
    ["Stock", "4 可用", email, "available", 4, null, "stock-count"],
    ["Sibling", "", '<a href="/store/group/sibling">Order</a>', "available", null, base + "sibling", "official-order"]
  ];
  const html = cases.map(([name, stock, links]) =>
    card({ name, stock }).replace(/<\/div>\s*$/, links + "</div>")).join("");
  const { products, summary } = runMonitor(html, { finalUrl: base });
  assert.deepEqual(summary, { total: 5, available: 3, unavailable: 0, unknown: 2, blocked: 0, error: 0 });
  for (const [name, , , status, count, url, badge] of cases) {
    const row = products.find((item) => item.name === name);
    assert.deepEqual([row?.status, row?.stockCount, row?.orderUrl, row?.evidenceLevel.value], [status, count, url, badge], name);
  }
});

test("Lagom keeps ISO-only invoice amounts and their comparison basis", () => {
  const cases = [
    ["Prefix", "CAD 24.00", "", "CAD 24.00/Quarterly", 24, "CAD"],
    ["Suffix", "24.00 EUR", "", "24.00 EUR/Quarterly", 24, "EUR"],
    ["Free", "0 SGD", "", "0 SGD/Quarterly", 0, "SGD"],
    ["Grouped", "JPY 1,200", "2 可用", "JPY 1,200/Quarterly", 1200, "JPY"],
    ["Range", "USD 12 – USD 24", "", "USD 12 – USD 24/Quarterly", 12, null],
    ["Fee", "12 EUR + 5 EUR setup fee", "", "12 EUR + 5 EUR setup fee/Quarterly", 12, null],
    ["Conflict", "USD 6 EUR", "", "USD 6 EUR/Quarterly", 6, null],
    ["Identifier", "SKU12 USD", "2 可用", null, null, null],
    ["Unknown unit", "12 USDT", "2 可用", null, null, null],
    ["Bad grouping", "12,34 CAD", "2 可用", null, null, null]
  ];
  const { products } = runMonitor(cases.map(([name, quote, stock]) =>
    card({ name, stock }).replace("$10.00 USD", quote).replace("月繳", "Quarterly")).join(""));
  assert.equal(products.length, cases.length);
  for (const [name, , , price, value, group] of cases) {
    const row = products.find((p) => p.name === name);
    assert.deepEqual([row.price, row.priceValue, recurringQuote(row, row.priceValue)?.group ?? null],
      [price, value, group], name);
  }
});

test("retired Lagom checkout links cannot make a plan orderable or identify its replacement", () => {
  const url = "https://fixture.invalid/catalog";
  const link = (path, attrs = "") => `<a ${attrs} href="/store/group/${path}">Order</a>`;
  const cases = [
    ["Deleted", "<del>" + link("old-a") + "</del>", "", "unknown", null, "fixture-deleted", "unverified"],
    ["Replaced", "<s>" + link("old-b") + "</s><ins>" + link("new-b") + "</ins>", "", "available", "new-b", "fixture:store:new-b", "official-order"],
    ["Counted", "<del><b>" + link("old-c") + "</b></del>", "3 可用", "available", null, "fixture-counted", "stock-count"],
    ["Live", link("live"), "", "available", "live", "fixture:store:live", "official-order"],
    ["Disabled", link("disabled", "disabled"), "", "unknown", null, "fixture:store:disabled", "unverified"],
    ["With stock", link("stock"), "5 可用", "available", "stock", "fixture:store:stock", "stock-count"],
    ["Old second", link("new-d") + "<del>" + link("old-d") + "</del>", "", "available", "new-d", "fixture:store:new-d", "official-order"],
    ["None", "", "", "unknown", null, "fixture-none", "unverified"]
  ];
  const html = cases.map(([name, links, stock]) =>
    card({ name, stock }).replace(/<\/div>\s*$/, links + "</div>")).join("");
  const { products, summary } = runMonitor(html, { id: "fixture", provider: "Fixture", url, finalUrl: url });
  assert.equal(summary.total, cases.length);
  assert.equal(summary.available, 5);
  for (const [name, , , status, slug, id, badge] of cases) {
    const row = products.find((item) => item.name === name);
    assert.deepEqual([row?.status, row?.orderUrl, row?.id, row?.evidenceLevel.value],
      [status, slug && new URL("/store/group/" + slug, url).href, id, badge], name);
  }
});

test("crossed-out Lagom specifications and routes are not current plan facts", () => {
  const html = `<div class="product"><h3>Changed plan</h3><div class="price">$12 USD / Monthly</div>
    <ul><li><del>CPU: 8 cores</del></li><li>CPU: 2 cores</li>
    <li><s>RAM: 32 GB</s></li><li>RAM: 4 GB</li>
    <li>Bandwidth: <del>10 Gbps</del><ins>1 Gbps</ins></li>
    <li><s>线路: retired route</s></li><li>线路: live route</li></ul>
    <a href="/store/group/live">Order</a></div>
    <div class="product"><h3>Fallback plan</h3><div class="price">$5 USD / Monthly</div>
    <p><del>NTT archived path</del></p><p>GTT current path</p></div>`;
  const { products } = runMonitor(html);
  const changed = products.find((product) => product.name === "Changed plan");
  assert.equal(changed.hardware, "2 cores / 4 GB");
  assert.equal(changed.bandwidth, "1 Gbps");
  assert.equal(changed.route, "live route");
  assert.equal(changed.raw.features.CPU, "2 cores");
  assert.equal(changed.orderUrl, new URL("/store/group/live", sourceUrl).href);
  assert.equal(products.find((product) => product.name === "Fallback plan").route, "GTT current path");
});

test("same store slug in different groups preserves each plan", () => {
  const url = "https://fixture.invalid/catalog";
  const read = (plans) => runMonitor(plans.map(card).join(""), {
    id: "fixture", provider: "Synthetic", url, finalUrl: url
  }).products;
  const plans = [
    { name: "East", href: "/store/east/basic" },
    { name: "West", href: "/index.php?rp=%2Fstore%2Fwest%2Fbasic%2F" },
    { name: "Other", href: "/store/east/pro" }
  ];
  const expected = { East: "fixture:store:east/basic", West: "fixture:store:west/basic", Other: "fixture:store:pro" };
  for (const rows of [read(plans), read(plans.toReversed())]) {
    assert.deepEqual(Object.fromEntries(rows.map((row) => [row.name, row.id])), expected);
  }
});

test("Lagom replacement titles preserve current rows and fallback IDs", () => {
  const headings = [
    "<h3><del>Retired Basic</del> <ins>Basic</ins></h3>",
    "<s><h3>精选</h3></s><h3>Mini</h3>",
    "<h3><s>Retired Pro</s></h3><h3>Pro</h3>",
    "<h3><del>Retired Solo</del></h3>",
    "<h3>Control</h3>",
    "<p>Unlabelled</p>"
  ];
  const url = "https://fixture.invalid/catalog";
  const html = headings.map((h) => '<div class="product">' + h + '<div class="price">$10 USD / Monthly</div></div>').join("");
  const { products } = runMonitor(html, { id: "fixture", provider: "Fixture", url, finalUrl: url });
  assert.deepEqual(products.map(({ name, id }) => [name, id]).sort(), [
    ["Basic", "fixture-basic"], ["Control", "fixture-control"], ["Mini", "fixture-mini"],
    ["Pro", "fixture-pro"], ["Unlabelled", "fixture-unlabelled"]
  ]);
});
