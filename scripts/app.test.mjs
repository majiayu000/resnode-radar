import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse, HTMLElement } from "node-html-parser";

// Parse the actual page and execute its modules, with only browser APIs and
// fetch replaced. No requests or monitor jobs run in this rendering test.
function installPage(t) {
  const document = parse(readFileSync(new URL("../index.html", import.meta.url), "utf8"));
  document.documentElement = document.querySelector("html");
  const handlers = new WeakMap();
  const styles = new WeakMap();
  const frames = new Map();
  const intervals = new Map();
  let nextFrame = 0;
  const globals = {
    document,
    window: { location: { href: "https://example.invalid/" }, addEventListener() {} },
    HTMLSelectElement: class { static [Symbol.hasInstance](node) { return node.tagName === "SELECT"; } },
    requestAnimationFrame(callback) { frames.set(++nextFrame, callback); return nextFrame; },
    setInterval(callback, delay) { intervals.set(delay, callback); }
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  for (const [name, descriptor] of Object.entries({
    contains: { value(other) {
      for (let node = other; node; node = node.parentNode) if (node === this) return true;
      return false;
    } },
    dataset: { get() { return Object.fromEntries(Object.entries(this.attributes).filter(([key]) => key.startsWith("data-")).map(([key, value]) => [key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase()), value])); } },
    style: { get() { if (!styles.has(this)) styles.set(this, {}); return styles.get(this); } },
    open: { get() { return this.hasAttribute("open"); } },
    scrollIntoView: { value() {} },
    showModal: { value() { this.setAttribute("open", ""); } },
    close: { value() { this.removeAttribute("open"); } },
    addEventListener: { value(event, handler) { if (!handlers.has(this)) handlers.set(this, {}); handlers.get(this)[event] = handler; } }
  })) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...descriptor });
    t.after(() => delete HTMLElement.prototype[name]);
  }
  const tokenList = Object.getPrototypeOf(document.documentElement.classList);
  t.mock.method(tokenList, "toggle", function (name, force = !this.contains(name)) {
    if (force) this.add(name); else this.remove(name);
    return force;
  });
  return {
    document,
    text: (selector) => document.querySelector(selector).textContent.trim(),
    click(selector) { const node = document.querySelector(selector); handlers.get(node).click({ target: node }); },
    clickInTable(selector) {
      const body = document.querySelector("[data-products]");
      handlers.get(body).click({ target: body.querySelector(selector) });
    },
    change(selector, value) {
      const node = document.querySelector(selector);
      node.value = value;
      handlers.get(node).change({ target: node });
    },
    input(selector, value) {
      const node = document.querySelector(selector);
      node.value = value;
      handlers.get(node).input({ target: node });
    },
    check(node) {
      node.checked = true;
      handlers.get(node).change({ target: node });
    },
    submitFrom(selector) {
      const form = document.querySelector(selector).closest("form");
      const event = new Event("submit", { cancelable: true });
      handlers.get(form)?.submit?.(event);
      return event.defaultPrevented;
    },
    tick(delay) { intervals.get(delay)(); },
    finishAnimations() {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach((callback) => callback(performance.now() + 1000));
    }
  };
}

const payload = {
  generatedAt: "2026-10-08T12:00:00Z", sourceCount: 1,
  summary: { total: 1, available: 1, unavailable: 0, blocked: 0, error: 0 },
  products: [{ id: "synthetic", sourceId: "test", provider: "Synthetic only", name: "Synthetic product", status: "available", stockCount: 3, orderUrl: "https://example.invalid/order" }]
};

function assertCategoryState(page, active) {
  for (const button of page.document.querySelectorAll("[data-category]")) {
    const selected = button.dataset.category === active;
    assert.equal(button.getAttribute("aria-pressed"), String(selected), button.dataset.category);
    assert.equal(button.classList.contains("is-active"), selected, button.dataset.category);
  }
}

function assertUnknownCategories(page, distribution) {
  for (const category of ["all", "home", "residential", "native", "dual-isp", "pending"]) {
    assert.equal(page.text(`[data-count-${category}]`), "-", category);
    assert.ok(!page.document.querySelector(`.cat[data-category="${category}"]`).hidden, category);
  }
  assert.equal(page.text("[data-ip-dist]"), distribution);
  assert.equal(page.document.querySelector("[data-ip-dist] .dist-row"), null);
}

function assertUnavailable(page) {
  assertUnknownCategories(page, "类型分布未知");
  assert.equal(page.text("[data-monitor-status]"), "本站数据加载失败");
  assert.ok(page.document.querySelector("[data-monitor-status]").classList.contains("has-warning"));
  assert.equal(page.text("[data-trust-state]"), "本站监控数据不可用");
  assert.equal(page.text("[data-trust-freshness]"), "当前库存未知");
  assert.equal(page.text("[data-monitor-summary]"), "监控数据不可用");
  assert.equal(page.text("[data-evidence-summary]"), "-");
  for (const selector of ["[data-products]", "[data-mobile-products]"]) {
    assert.match(page.text(selector), /本站监控数据加载失败/);
    assert.doesNotMatch(page.text(selector), /Synthetic product/);
  }
  for (const selector of ["[data-stat-total]", "[data-stat-available]", "[data-stat-unavailable]", "[data-stat-sources]", "[data-ring-pct]", "[data-trust-age]", "[data-sync]"]) {
    assert.equal(page.text(selector), "-", selector);
  }
  assert.equal(page.text("[data-result-count]"), "显示 0 / 0 条");
}

test("site data loading, errors, and repeated refreshes stay consistent", async (t) => {
  const page = installPage(t);
  let now = Date.parse(payload.generatedAt);
  t.mock.method(Date, "now", () => now);
  const requests = [];
  t.mock.method(globalThis, "fetch", (url, options) => {
    assert.match(url, /^data\/products\.json\?t=\d+$/);
    assert.equal(options.cache, "no-store");
    return new Promise((resolve, reject) => requests.push({ resolve, reject }));
  });
  const settle = async (kind, responsePayload = payload) => {
    const request = requests.shift();
    assert.ok(request);
    if (kind === "network") request.reject(new TypeError("Failed to fetch"));
    else if (kind === "http") request.resolve(new Response("Unavailable", { status: 503 }));
    else if (kind === "json") request.resolve(new Response("{invalid"));
    else request.resolve(new Response(JSON.stringify(responsePayload)));
    await new Promise(setImmediate);
  };
  const assertLoading = () => {
    assertUnknownCategories(page, "等待监控数据");
    assert.equal(page.text("[data-monitor-status]"), "加载监控数据中");
    assert.equal(page.text("[data-trust-freshness]"), "加载中");
    assert.match(page.text("[data-mobile-products]"), /加载监控数据中/);
    assert.ok(!page.document.querySelector("[data-monitor-status]").classList.contains("has-warning"));
    assert.ok(page.document.querySelector(".skel-row"));
    assert.equal(page.text("[data-result-count]"), "加载中…");
  };
  const assertSuccess = () => {
    assert.equal(page.text("[data-count-all]"), "1");
    assert.equal(page.text("[data-count-pending]"), "1");
    assert.equal(page.text("[data-count-home]"), "0");
    assert.equal(page.text('[data-ip-dist] [data-category="pending"] .dist-pct'), "100.0%");
    assert.equal(page.text('[data-ip-dist] [data-category="home"] .dist-pct'), "0.0%");
    page.finishAnimations();
    assert.equal(page.text("[data-monitor-status]"), "监控快照已加载");
    assert.ok(!page.document.querySelector("[data-monitor-status]").classList.contains("has-warning"));
    assert.equal(page.text("[data-stat-total]"), "1");
    assert.equal(page.text("[data-stat-unavailable]"), "0");
    assert.match(page.text("[data-products]"), /Synthetic product/);
    assert.match(page.text("[data-mobile-products]"), /Synthetic product/);
  };
  await t.test("initial markup keeps category counts unknown before the script runs", () => {
    assertUnknownCategories(page, "等待监控数据");
    assertCategoryState(page, "all");
  });
  await import("../app.js");
  await t.test("initial pending request shows loading", assertLoading);
  await t.test("inventory controls keep the loading state until the first snapshot arrives", () => {
    page.change("[data-sort]", "price");
    assertLoading();
    page.click('[data-category="home"]');
    assertLoading();
    page.click("[data-filter-reset]");
    assertLoading();
    page.click('[data-category="all"]');
    page.change("[data-sort]", "recommend");
  });
  for (const kind of ["network", "json"]) {
    await settle(kind);
    await t.test(`${kind} failure is site data unavailable, not zero inventory`, () => assertUnavailable(page));
    page.click("[data-filter-reset]");
    await t.test(`${kind} failure survives filter reset`, () => assertUnavailable(page));
    page.click("[data-refresh]");
    await t.test(`retry after ${kind} failure shows loading`, assertLoading);
  }
  await settle("success");
  await t.test("success recovers product rows and summaries", assertSuccess);
  await t.test("only measured nonempty distribution categories can switch the inventory view", () => {
    for (const row of page.document.querySelectorAll("[data-ip-dist] .dist-row")) {
      const empty = row.dataset.category !== "pending";
      assert.equal(row.hasAttribute("disabled"), empty, row.dataset.category);
      assert.equal(row.querySelector(".dist-pct").textContent, empty ? "0.0%" : "100.0%");
    }
    page.click('[data-ip-dist] [data-category="pending"]');
    assertCategoryState(page, "pending");
    assert.equal(page.text("[data-result-count]"), "显示 1 / 1 条");
    page.click('.cat[data-category="all"]');
  });
  for (const [name, products, total] of [
    ["missing product list", undefined, 1],
    ["non-array product list", {}, 1],
    ["empty snapshot", [], 0],
    ["fewer rows than advertised", payload.products, 2],
    ["more rows than advertised", [...payload.products, ...payload.products], 1]
  ]) {
    await t.test(`${name} is a load failure, not an inventory result`, async () => {
      page.click("[data-refresh]");
      await settle("success", { ...payload, products, summary: { ...payload.summary, total } });
      page.finishAnimations();
      assertUnavailable(page);
    });
  }
  const onlyError = { ...payload.products[0], status: "error", stockCount: null, orderUrl: null };
  const preciseEvidence = { value: "stock-count", label: "精确库存", className: "is-count" };
  for (const [name, sample] of [
    ["impossible 200% orderability", { ...payload, summary: { ...payload.summary, available: 2 } }],
    ["swapped status buckets with the correct total", { ...payload, products: [onlyError] }],
    ["missing nonzero bucket", { ...payload, summary: { ...payload.summary, available: undefined } }],
    ["numeric string bucket", { ...payload, summary: { ...payload.summary, blocked: "0" } }],
    ["unexpected row status", { ...payload, products: [{ ...payload.products[0], status: "retired" }] }],
    ["inflated source count", { ...payload, sourceCount: 2 }],
    ...[undefined, null, "", " ", 7].map((id) => [`invalid product id ${JSON.stringify(id)}`, {
      ...payload, products: [{ ...payload.products[0], id }]
    }]),
    ...["test", "another-source"].map((sourceId) => [`duplicate product id in ${sourceId}`, {
      ...payload, sourceCount: sourceId === "test" ? 1 : 2, summary: { total: 2, available: 2 },
      products: [payload.products[0], { ...payload.products[0], sourceId, name: "Different display name" }]
    }]),
    ["unidentified source", { ...payload, products: [{ ...payload.products[0], sourceId: " " }] }],
    ...[
      ["boolean stock count", true], ["whitespace stock count", " "], ["negative stock count", -2],
      ["fractional stock count", 1.5], ["unsafe stock count", Number.MAX_SAFE_INTEGER + 1],
      ["string stock count", "7"], ["available with zero stock", 0]
    ].map(([name, stockCount]) => [name, { ...payload, products: [{ ...payload.products[0], stockCount }] }]),
    ["precise stock evidence without a count", { ...payload, products: [{ ...payload.products[0], stockCount: null, evidenceLevel: preciseEvidence }] }],
    ["precise stock evidence with zero stock", { ...payload, products: [{ ...payload.products[0], status: "unavailable", stockCount: 0, evidenceLevel: preciseEvidence, orderUrl: null }], summary: { ...payload.summary, available: 0, unavailable: 1 } }]
  ]) {
    await t.test(`rejects ${name} before drawing inventory or its health indicators`, async () => {
      page.click("[data-refresh]");
      await settle("success", sample);
      page.finishAnimations();
      assertUnavailable(page);
    });
  }
  await t.test("availability requires an order path, positive count, or observed AaITR stock", async () => {
    const catalog = "https://example.invalid/catalog";
    const bare = { ...payload.products[0], stockCount: null, orderUrl: null, sourceUrl: catalog };
    const reader = { ...bare, adapter: "aaitr_store",
      raw: { strategy: "reader_snapshot", sourcePageUrl: catalog, stockLabel: "In Stock" } };
    const official = { ...bare, adapter: "aaitr_store",
      raw: { strategy: "direct_http", stockBasis: "plan_label", stockLabel: "Plenty in Stock" } };
    const cases = [
      ["unsubstantiated status", bare, false],
      ["badge without an observation", { ...bare, evidenceLevel: { value: "official-order", label: "入口", className: "is-official" } }, false],
      ["placeholder link", { ...bare, orderUrl: "#" }, false],
      ["malformed checkout", { ...bare, orderUrl: "https://" }, false],
      ["legacy sold-out Reader catalog", { ...reader, orderUrl: catalog, raw: { ...reader.raw, stockLabel: "Sold Out" } }, false],
      ["Reader observation from a different catalog", { ...reader, sourceUrl: catalog + "/other" }, false],
      ["unconfirmed official label", { ...official, raw: { ...official.raw, stockBasis: undefined } }, false],
      ["positive quantity without checkout", { ...bare, stockCount: 2 }, true],
      ["checkout without quantity", { ...bare, orderUrl: "https://example.invalid/cart?pid=1" }, true],
      ["Reader stock without stored badge", reader, true],
      ["older Reader catalog plus positive stock", { ...reader, orderUrl: catalog }, true],
      ["official plan stock without checkout", official, true]
    ];
    for (const [name, row, valid] of cases) {
      page.click("[data-refresh]");
      await settle("success", { ...payload, products: [row] });
      page.finishAnimations();
      assert.equal(page.text("[data-ring-pct]"), valid ? "100%" : "-", name);
      assert.equal(page.document.querySelectorAll("[data-products] tr[data-key]").length, Number(valid), name);
      if (!valid) assertUnavailable(page);
    }
  });
  await t.test("multiple rows share one source and omitted zero buckets in older summaries stay readable", async () => {
    page.click("[data-refresh]");
    await settle("success", { ...payload, products: [payload.products[0], { ...onlyError, id: "second" }], summary: { total: 2, available: 1, error: 1 } });
    page.finishAnimations();
    assert.equal(page.text("[data-stat-sources]"), "1");
    assert.equal(page.text("[data-stat-total]"), "2");
    assert.equal(page.text("[data-ring-pct]"), "50%");
    assert.equal(page.text("[data-monitor-status]"), "监控有异常源");
  });
  page.click("[data-refresh]");
  await settle("success");
  await t.test("a complete snapshot recovers after incomplete JSON", assertSuccess);
  await t.test("submitting inventory filters keeps the search on the current page", () => {
    page.change("[data-filter-provider]", payload.products[0].provider);
    assert.equal(page.submitFrom("[data-search]"), true, "a native GET would reload and clear the filters");
    assert.equal(page.document.querySelector("[data-filter-provider]").value, payload.products[0].provider);
    assert.equal(page.text("[data-result-count]"), "显示 1 / 1 条");
    page.click("[data-filter-reset]");
  });
  await t.test("sortable headers expose native buttons and track the active sort from either control", () => {
    const menu = page.document.querySelector("[data-sort]");
    const assertSort = (key, direction) => {
      const marked = page.document.querySelectorAll("th[aria-sort]");
      assert.equal(marked.length, direction ? 1 : 0, key);
      if (direction) {
        assert.equal(marked[0].getAttribute("data-sort-col"), key);
        assert.equal(marked[0].getAttribute("aria-sort"), direction);
      }
    };
    for (const [key, direction] of [["region", "ascending"], ["price", "other"], ["stock", "other"]]) {
      const selector = `th[data-sort-col="${key}"] button`;
      const button = page.document.querySelector(selector);
      assert.ok(button, key);
      assert.equal(button.getAttribute("type"), "button");
      assert.ok(button.getAttribute("aria-label").includes(button.textContent.trim()));
      // Enter and Space activate a native button by dispatching a click.
      page.click(selector);
      assert.equal(menu.value, key);
      assertSort(key, direction);
    }
    page.change("[data-sort]", "region");
    assertSort("region", "ascending");
    for (const key of ["updated", "recommend"]) {
      page.change("[data-sort]", key);
      assertSort(key, null);
    }
  });
  await t.test("desktop disclosure exposes evidence through a native button and keeps pointer state in sync", () => {
    const button = page.document.querySelector("[data-products] button[data-toggle-detail]");
    assert.ok(button, "product details need a keyboard-operable control");
    assert.equal(button.getAttribute("type"), "button");
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.ok(button.getAttribute("aria-label").includes(payload.products[0].name));
    // Native buttons dispatch click for Enter/Space. The delegated click path
    // must update the same button without discarding keyboard focus.
    page.clickInTable("[data-toggle-detail]");
    assert.equal(button.getAttribute("aria-expanded"), "true");
    assert.match(page.text("[data-products] .row-detail"), /抓取时间/);
    assert.match(page.text("[data-products] .row-detail"), /来源/);
    assert.equal(page.document.querySelector("[data-products] [data-toggle-detail]"), button);
    for (const selector of ["input[data-select]", "a.prov", "a.link"]) {
      page.clickInTable(selector);
      assert.equal(button.getAttribute("aria-expanded"), "true", selector);
    }
    page.clickInTable(".cell-note");
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(page.document.querySelector("[data-products] .row-detail"), null);
    page.clickInTable(".cell-note");
    assert.equal(button.getAttribute("aria-expanded"), "true");
    page.clickInTable("[data-toggle-detail]");
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(page.document.querySelector("[data-products] .row-detail"), null);
  });
  await t.test("rendered mobile inventory and its controls have no aria-hidden ancestor", () => {
    const cards = page.document.querySelector("[data-mobile-products]");
    for (const selector of ["h3", "input[data-select]", "a.link"]) {
      const element = cards.querySelector(selector);
      assert.ok(element, `expected a rendered ${selector}`);
      assert.ok(!element.closest('[aria-hidden="true"]'), `${selector} is inside an aria-hidden subtree`);
    }
  });
  page.click("[data-refresh]");
  await t.test("pending refresh retains the previous summary", () => assert.equal(page.text("[data-stat-total]"), "1"));
  await settle("http");
  await t.test("HTTP failure clears previously loaded data", () => {
    assertUnavailable(page);
    assert.match(page.text("[data-products]"), /HTTP 503/);
  });
  page.click("[data-refresh]");
  await settle("success");
  page.click("[data-refresh]");
  await settle("network");
  page.finishAnimations();
  await t.test("rapid failure cannot restore counts from an earlier success animation", () => assertUnavailable(page));
  page.click("[data-refresh]");
  await settle("success");
  await t.test("a later success clears the error and warning", assertSuccess);

  await t.test("the displayed snapshot ages without a reload and expires at 18 hours", () => {
    // Longest observed gap between scheduled monitor runs: 11 h 47 m.
    now += (11 * 60 + 47) * 60_000;
    page.tick(60_000);
    assert.equal(page.text("[data-trust-age]"), "11 小时前");
    assert.equal(page.text("[data-trust-freshness]"), "已发布快照");
    assert.equal(page.text("[data-monitor-status]"), "监控快照已加载");
    assert.ok(!page.document.querySelector("[data-monitor-status]").classList.contains("has-warning"));
    now += (6 * 60 + 12) * 60_000;
    page.tick(60_000);
    assert.equal(page.text("[data-trust-age]"), "17 小时前");
    assert.equal(page.text("[data-trust-freshness]"), "已发布快照");
    now += 60_000;
    page.tick(60_000);
    assert.equal(page.text("[data-trust-age]"), "18 小时前");
    assert.equal(page.text("[data-trust-freshness]"), "快照已过期");
    assert.equal(page.text("[data-monitor-status]"), "快照已过期");
    assert.ok(page.document.querySelector("[data-monitor-status]").classList.contains("has-warning"));
    assert.match(page.text("[data-products]"), /Synthetic product/);
    assert.equal(requests.length, 0);
  });

  await t.test("unknown or future timestamps never appear current", async () => {
    for (const invalid of [undefined, "invalid", "2026-10-08", "2026-10-08T12:00:00",
      "2026-02-30T12:00:00Z", "2025-02-29T12:00:00Z", new Date(now + 60_000).toISOString()]) {
      page.click("[data-refresh]");
      await settle("success", { ...payload, generatedAt: invalid });
      assert.equal(page.text("[data-trust-age]"), "未知");
      assert.equal(page.text("[data-sync]"), "-");
      assert.equal(page.text("[data-monitor-status]"), "快照时间未知");
      assert.ok(page.document.querySelector("[data-monitor-status]").classList.contains("has-warning"));
      assert.match(page.text("[data-products]"), /Synthetic product/);
    }
  });

  await t.test("fresh data separates order entries, precise stock, snapshots, and source errors", async () => {
    const product = payload.products[0];
    const products = [product,
      { ...product, id: "order-only", stockCount: null },
      { ...product, id: "snapshot", evidenceLevel: { value: "snapshot", label: "第三方快照", className: "is-snapshot" } },
      { ...product, id: "failed", status: "error", stockCount: null, orderUrl: null }
    ];
    page.click("[data-refresh]");
    await settle("success", {
      ...payload,
      generatedAt: new Date(now).toISOString(),
      summary: { ...payload.summary, total: 4, available: 3, error: 1 },
      products
    });
    assert.equal(page.text("[data-monitor-status]"), "监控有异常源");
    assert.equal(page.text("[data-monitor-summary]"), "未取得数据：访问受阻 0 条 · 抓取失败 1 条");
    assert.equal(page.text("[data-evidence-summary]"), "精确库存 1 条 · 官方订购入口 1 条 · 第三方快照 1 条 · 抓取失败 1 条");
    assert.equal(page.text("[data-trust-age]"), "刚刚更新");
    assert.equal(page.text("[data-trust-freshness]"), "已发布快照");
    const rowBadges = [...page.document.querySelectorAll("[data-products] .chip-evidence")].map((node) => node.textContent.trim());
    assert.deepEqual(rowBadges.sort(), ["官方订购入口", "抓取失败", "精确库存 3", "第三方快照"].sort());
  });
  await t.test("source health counts blocked official catalogs separately from final row outcomes", async () => {
    const row = (id, sourceId, strategy, attempts) => ({
      ...payload.products[0], id, sourceId, adapter: "aaitr_store", status: "unavailable",
      stockCount: null, orderUrl: null, raw: { strategy, attempts }
    });
    const blocked = (strategy) => ({ strategy, outcome: "blocked" });
    const main = "reader_snapshot";
    const first = row("first", "a", main, [blocked("direct_http")]);
    const controls = [
      row("discovery", "b", main, [blocked("discovery")]),
      row("reader", "b", main, [blocked("reader_snapshot")]),
      row("direct success", "c", "direct_http", [blocked("direct_http")]),
      row("parse failure", "c", main, [{ strategy: "direct_http", outcome: "parse_error" }]),
      row("legacy", "b", main, undefined)
    ];
    for (const [products, expected] of [
      [[first, row("same", "a", main, [blocked("headless_chrome")]), ...controls], 1],
      [[first, row("other", "d", main, [blocked("discovered_http")]), ...controls], 2],
      [controls, 0]
    ]) {
      page.click("[data-refresh]");
      await settle("success", { ...payload, generatedAt: new Date(now).toISOString(),
        sourceCount: new Set(products.map((p) => p.sourceId)).size,
        summary: { total: products.length, unavailable: products.length }, products });
      const note = expected ? ` · ${expected} 个来源使用第三方快照（官方目录访问受阻）` : "";
      for (let turn = 0; turn < 2; turn++) {
        assert.equal(page.text("[data-monitor-status]"), expected ? "监控有异常源" : "监控快照已加载");
        assert.equal(page.document.querySelector("[data-monitor-status]").classList.contains("has-warning"), expected > 0);
        page.tick(60_000);
      }
      assert.equal(page.text("[data-monitor-summary]"), `未取得数据：访问受阻 0 条 · 抓取失败 0 条${note}`);
      page.finishAnimations();
      assert.equal(page.text("[data-stat-unavailable]"), String(products.length));
      assert.equal(page.text("[data-ring-pct]"), "0%");
    }
  });
  await t.test("catalog-only evidence stays unverified when a snapshot lacks stored badges", async () => {
    const products = [
      { ...payload.products[0], id: "catalog", status: "unknown", stockCount: null, orderUrl: null,
        evidence: "Fixture Lagom product card parsed from official page; stock=not stated; order=no" },
      { ...payload.products[0], id: "linked", stockCount: null }
    ];
    page.click("[data-refresh]");
    await settle("success", { ...payload, products, summary: { ...payload.summary, total: 2, unknown: 1 } });
    assert.equal(page.text("[data-evidence-summary]"), "官方订购入口 1 条 · 待核验 1 条");
    for (const view of ["[data-products]", "[data-mobile-products]"]) {
      const labels = [...page.document.querySelectorAll(`${view} .chip-evidence`)].map((node) => node.textContent.trim());
      assert.deepEqual(labels.sort(), ["官方订购入口", "证据待核验"].sort());
    }
  });
  await t.test("the evidence summary accounts for every row badge, even on an entirely unavailable snapshot", async () => {
    const rows = [
      ["stock-count", "精确库存", "available"], ["official-order", "官方订购入口", "available"],
      ["snapshot", "第三方快照", "available"], ["unverified", "待核验", "unknown"],
      ["unavailable", "不可订购", "unavailable"], ["unavailable", "不可订购", "unavailable"],
      ["blocked", "直连受阻", "blocked"], ["error", "抓取失败", "error"]
    ];
    for (const fixture of [rows, rows.filter(([level]) => level === "unavailable")]) {
      const products = fixture.map(([value, label, status], i) => ({
        ...payload.products[0], id: `evidence-${i}`, status,
        stockCount: value === "stock-count" ? 3 : value === "unavailable" ? 0 : null,
        orderUrl: value === "official-order" ? "https://example.invalid/order" : null,
        ...(value === "snapshot" ? { adapter: "aaitr_store", sourceUrl: "https://example.invalid/catalog",
          raw: { strategy: "reader_snapshot", sourcePageUrl: "https://example.invalid/catalog", stockLabel: "In Stock" } } : {}),
        evidenceLevel: { value, label, className: "is-test" }
      }));
      const summary = { total: products.length, available: 0, unknown: 0, unavailable: 0, blocked: 0, error: 0 };
      for (const { status } of products) summary[status]++;
      page.click("[data-refresh]");
      await settle("success", { ...payload, products, summary });
      const evidence = page.text("[data-evidence-summary]").split(" · ").sort();
      for (const view of ["[data-products]", "[data-mobile-products]"]) {
        const counts = new Map();
        for (const badge of page.document.querySelectorAll(`${view} .chip-evidence`)) {
          const label = badge.textContent.trim();
          counts.set(label, (counts.get(label) ?? 0) + 1);
        }
        assert.equal([...counts.values()].reduce((a, b) => a + b, 0), products.length, view);
        assert.deepEqual(evidence, [...counts].map(([label, count]) => `${label} ${count} 条`).sort(), view);
      }
    }
  });
  await t.test("inventory actions link to the destination named on desktop and mobile", async () => {
    const sourceUrl = "https://example.invalid/source";
    const orderUrl = "https://example.invalid/order";
    const finalUrl = "https://example.invalid/final";
    const cases = [
      { status: "available", orderUrl, sourceUrl, label: "直达购买", href: orderUrl },
      ...["unavailable", "unknown", "blocked", "error"].map((status) => ({
        status, orderUrl, sourceUrl, label: "查看源", href: sourceUrl
      })),
      { status: "available", stockCount: 3, sourceUrl, label: "查看源", href: sourceUrl },
      ...["#", "/cart.php?pid=7", "https://", "ftp://example.invalid/cart"].map((orderUrl) => ({
        status: "available", stockCount: 3, orderUrl, sourceUrl, label: "查看源", href: sourceUrl
      })),
      { status: "available", stockCount: 3, orderUrl: "/cart", finalUrl, label: "查看源", href: finalUrl },
      { status: "unknown", orderUrl, finalUrl, label: "查看源", href: finalUrl }
    ];
    for (const { label, href, ...fields } of cases) {
      const product = { id: "synthetic", sourceId: "test", provider: "Synthetic", name: "Test plan", ...fields };
      page.click("[data-refresh]");
      await settle("success", { ...payload, products: [product], summary: { total: 1, [fields.status]: 1 } });
      for (const view of ["[data-products]", "[data-mobile-products]"]) {
        const link = page.document.querySelector(`${view} a.link`);
        assert.equal(link.textContent.trim(), label);
        assert.equal(link.getAttribute("href"), href, `${view} ${fields.status} ${label}`);
      }
    }
  });
  await t.test("a mobile buyer can inspect the record without opening checkout or selecting another plan", async () => {
    const sample = {
      ...payload.products[0], note: "Plan overview", evidence: "Observed <3 units> & an order link",
      fetchedAt: "2024-06-05T12:00:00Z", sourceUrl: "https://example.invalid/catalog"
    };
    const renderCard = async (product) => {
      page.click("[data-refresh]");
      await settle("success", { ...payload, products: [product] });
      return page.document.querySelector("[data-mobile-products] article");
    };
    const card = await renderCard(sample);
    assert.match(card.querySelector("p").textContent, /Plan overview/);
    assert.equal(card.querySelector("a.link").getAttribute("href"), sample.orderUrl);
    const details = card.querySelector("details");
    assert.ok(details, "the single plan must expose its own evidence");
    assert.ok(details.querySelector("summary"));
    assert.equal(details.querySelector(".detail-evidence").textContent, sample.evidence);
    assert.match(details.textContent, /抓取时间[^\n]*2024/, "show the row timestamp, not the snapshot date");
    assert.equal(details.querySelector("a").getAttribute("href"), sample.sourceUrl);

    const fallback = await renderCard({ ...sample, sourceUrl: null, finalUrl: "https://example.invalid/final" });
    assert.equal(fallback.querySelector("details a").getAttribute("href"), "https://example.invalid/final");

    const sourceOnly = await renderCard({ ...sample, orderUrl: null, note: "-", fetchedAt: null });
    assert.equal(sourceOnly.querySelector("p").textContent, sample.evidence);
    assert.equal(sourceOnly.querySelector("a.link").getAttribute("href"), sample.sourceUrl);
    assert.equal(sourceOnly.querySelectorAll("a").length, 1, "don't repeat the primary source link");
    assert.equal(sourceOnly.querySelector("details"), null, "don't offer an empty disclosure");
  });
  await t.test("older LisaHost snapshots expose the recorded monthly quota and NAT port allowance", async () => {
    const sample = { ...payload.products[0], provider: "LisaHost", adapter: "whmcs_group",
      bandwidth: "100Mbps / 1 IPv4", raw: { features: { 带宽: "100Mbps", IP: "1 IPv4" } } };
    const plan = (id, features, overrides = {}) => ({
      ...sample, id, name: id, raw: { features: { ...sample.raw.features, ...features } }, ...overrides
    });
    const products = [
      plan("Capped", { 月流量: "3000GB" }),
      plan("Unlimited", { 月流量: "不限" }),
      plan("NAT port allowance", { 流量: "100GB", IP: "共享1 IPv4", NAT端口: "2 TCP/UDP" }, { bandwidth: "100Mbps / 100GB / 共享1 IPv4" }),
      plan("Both fields", { 月流量: "500GB", NAT端口: "6 TCP/UDP" }),
      plan("Partial update", { 月流量: "500GB", NAT端口: "6 TCP/UDP" }, { bandwidth: "100Mbps / 月流量 500GB / 1 IPv4" }),
      plan("Current projection", { 月流量: "500GB", NAT端口: "6 TCP/UDP" }, { bandwidth: "100Mbps / 月流量 500GB / 1 IPv4 / NAT端口 6 TCP/UDP" }),
      plan("Different field", { 月流量: "3000GB", NAT端口: "2 TCP/UDP" }, { bandwidth: "An existing network description" }),
      plan("Absent fields", {}),
      plan("Other provider", { 月流量: "3000GB" }, { provider: "Other provider" }),
      plan("Other adapter", { 月流量: "3000GB" }, { adapter: "other" })
    ];
    const expected = new Map([
      ["Capped", "100Mbps / 月流量 3000GB / 1 IPv4"],
      ["Unlimited", "100Mbps / 月流量 不限 / 1 IPv4"],
      ["NAT port allowance", "100Mbps / 100GB / 共享1 IPv4 / NAT端口 2 TCP/UDP"],
      ["Both fields", "100Mbps / 月流量 500GB / 1 IPv4 / NAT端口 6 TCP/UDP"],
      ["Partial update", "100Mbps / 月流量 500GB / 1 IPv4 / NAT端口 6 TCP/UDP"],
      ["Current projection", "100Mbps / 月流量 500GB / 1 IPv4 / NAT端口 6 TCP/UDP"],
      ["Different field", "An existing network description"],
      ["Absent fields", "100Mbps / 1 IPv4"],
      ["Other provider", "100Mbps / 1 IPv4"],
      ["Other adapter", "100Mbps / 1 IPv4"]
    ]);
    page.click("[data-refresh]");
    await settle("success", { ...payload, products, summary: { total: products.length, available: products.length } });
    const table = page.document.querySelectorAll("[data-products] tr[data-key]");
    assert.equal(table.length, expected.size);
    for (const row of table) {
      assert.equal(row.querySelector(".spec-bw").textContent, expected.get(row.querySelector(".prov-sub").textContent));
    }
    const network = (card) => card.querySelectorAll("dt").find((dt) => dt.textContent === "流量").nextElementSibling.textContent;
    const mobile = page.document.querySelectorAll("[data-mobile-products] article");
    assert.equal(mobile.length, expected.size);
    for (const card of mobile) assert.equal(network(card), expected.get(card.querySelector("h3").textContent));
    page.document.querySelectorAll("[data-products] [data-select]").forEach((input) => page.check(input));
    page.click("[data-open-compare]");
    const compared = page.document.querySelectorAll("[data-compare-grid] article");
    assert.equal(compared.length, expected.size);
    for (const card of compared) assert.equal(network(card), expected.get(card.querySelector("p").textContent));
  });
  await t.test("legacy YINNET starting amounts retain the recorded monthly term in every price cell", async () => {
    const base = { ...payload.products[0], provider: "YINNET", adapter: "lagom_product_list",
      note: "起 $10.00 USD 月繳 / CPU：2核 / 內存：8GB", price: "$10.00 USD", priceValue: 10 };
    const cases = [
      ["Old note", {}, "起 $10.00 USD 月繳"],
      ["Quote only", { note: "起 $10.00 USD 月繳" }, "起 $10.00 USD 月繳"],
      ["Current price", { price: "起 $10.00 USD/月繳" }, "起 $10.00 USD/月繳"],
      ["Fixed price", { price: "$10.00 USD/月繳" }, "$10.00 USD/月繳"],
      ["Amount mismatch", { note: "起 $11.00 USD 月繳 / CPU：2核" }, base.price],
      ["Incidental quote", { note: "其他套餐起 $10.00 USD 月繳 / CPU：2核" }, base.price],
      ["Different cycle", { note: "起 $10.00 USD 年繳 / CPU：2核" }, base.price],
      ["Another charge", { note: "起 $10.00 USD 月繳 + $5 setup / CPU：2核" }, base.price],
      ["Separate fee", { note: "起 $10.00 USD 月繳 / $5 setup" }, base.price],
      ["Other vendor", { provider: "Other" }, base.price],
      ["Other adapter", { adapter: "other" }, base.price],
      ["Failed", { status: "error", stockCount: null, orderUrl: null }, base.price],
      ["No price", { price: null }, "价格未标明"],
      ["No note", { note: null }, base.price]
    ];
    const products = cases.map(([id, fields]) => ({ ...base, name: id, id, ...fields }));
    const expected = new Map(cases.map(([id, , price]) => [id, price]));
    page.click("[data-refresh]");
    await settle("success", { ...payload, products, summary: { total: products.length, available: products.length - 1, error: 1 } });
    const rows = page.document.querySelectorAll("[data-products] tr[data-key]");
    assert.equal(rows.length, products.length);
    for (const row of rows) {
      assert.equal(row.querySelector(".cell-price").textContent.trim(), expected.get(row.querySelector(".prov-sub").textContent));
    }
    for (const [id] of cases) page.clickInTable(`[aria-label="${id}的产品详情"]`);
    for (const input of page.document.querySelectorAll("[data-products] input[data-select]")) page.check(input);
    page.click("[data-open-compare]");
    for (const [view, name] of [[".row-detail", null], [".mobile-product-card", "h3"], [".compare-card", "p"]]) {
      const cards = page.document.querySelectorAll(view);
      assert.equal(cards.length, products.length);
      for (const card of cards) {
        const fields = new Map(card.querySelectorAll("dt").map((dt) => [dt.textContent, dt.nextElementSibling.textContent.trim()]));
        const id = name ? card.querySelector(name).textContent : fields.get("产品");
        assert.equal(fields.get("价格"), expected.get(id), view + " " + id);
      }
    }
    page.document.querySelector("[data-compare-dialog]").close();
  });
  await t.test("older YINNET snapshots show the recorded memory, disk, and link speed", async () => {
    const sample = {
      ...payload.products[0], provider: "YINNET", adapter: "lagom_product_list",
      raw: { features: { CPU: "1 vCPU", 內存: "1GB", 硬盤: "10GB", 帶寬: "100Mbps", 流量: "1000GB", IP: "1 IPv4" } },
      hardware: "1 vCPU", bandwidth: "1000GB / 1 IPv4"
    };
    const products = [
      { ...sample, id: "korea", name: "Korea fixture" },
      { ...sample, id: "japan", name: "Japan fixture", raw: { features: { ...sample.raw.features, 帶寬: "200Mbps" } } },
      { ...sample, id: "current", name: "Current fixture", hardware: "1 vCPU / 1GB / 10GB", bandwidth: "100Mbps / 1000GB / 1 IPv4" },
      { ...sample, id: "different", name: "Different projection", hardware: "Already specified hardware", bandwidth: "Already specified network" },
      { ...sample, id: "other-provider", name: "Other provider", provider: "Synthetic vendor" },
      { ...sample, id: "other-adapter", name: "Other adapter", adapter: "other" }
    ];
    const expected = new Map([
      ["Korea fixture", ["1 vCPU / 1GB / 10GB", "100Mbps / 1000GB / 1 IPv4"]],
      ["Japan fixture", ["1 vCPU / 1GB / 10GB", "200Mbps / 1000GB / 1 IPv4"]],
      ["Current fixture", ["1 vCPU / 1GB / 10GB", "100Mbps / 1000GB / 1 IPv4"]],
      ["Different projection", ["Already specified hardware", "Already specified network"]],
      ["Other provider", ["1 vCPU", "1000GB / 1 IPv4"]],
      ["Other adapter", ["1 vCPU", "1000GB / 1 IPv4"]]
    ]);
    page.click("[data-refresh]");
    await settle("success", { ...payload, products, summary: { total: products.length, available: products.length } });
    const table = page.document.querySelectorAll("[data-products] tr[data-key]");
    assert.equal(table.length, expected.size);
    for (const row of table) {
      const specs = [row.querySelector(".spec-hw").textContent, row.querySelector(".spec-bw").textContent];
      assert.deepEqual(specs, expected.get(row.querySelector(".prov-sub").textContent));
    }
    const fields = (card) => ["配置", "流量"].map((label) => card.querySelectorAll("dt").find((dt) => dt.textContent === label).nextElementSibling.textContent);
    const mobile = page.document.querySelectorAll("[data-mobile-products] article");
    assert.equal(mobile.length, expected.size);
    for (const card of mobile) assert.deepEqual(fields(card), expected.get(card.querySelector("h3").textContent));
    page.document.querySelectorAll("[data-products] [data-select]").forEach((input) => page.check(input));
    page.click("[data-open-compare]");
    const compared = page.document.querySelectorAll("[data-compare-grid] article");
    assert.equal(compared.length, expected.size);
    for (const card of compared) assert.deepEqual(fields(card), expected.get(card.querySelector("p").textContent));
  });
  await t.test("AaITR Reader address lists are not displayed as network routes", async () => {
    const addresses = "192.0.2.4 , 198.51.100.8";
    const makePlan = (id, route, tField, strategy = "reader_snapshot") => ({
      ...payload.products[0], id, name: id, adapter: "aaitr_store", route,
      raw: { strategy, features: { T: tField } }
    });
    const products = [
      makePlan("A endpoints", addresses, addresses),
      makePlan("B single endpoint", "192.0.2.7", "192.0.2.7"),
      makePlan("C named route", "CN2 GIA", addresses),
      makePlan("D mixed route", "AS64500 / 192.0.2.9", "AS64500 / 192.0.2.9"),
      makePlan("E other strategy", addresses, addresses, "direct_http"),
      { ...makePlan("F other adapter", addresses, addresses), adapter: "other" }
    ];
    page.click("[data-refresh]");
    await settle("success", { ...payload, products, summary: { total: products.length, available: products.length } });
    const expected = new Map(products.map((p, i) => [p.name, i < 2 ? "-" : p.route]));
    const routeIn = (card) => card.querySelectorAll("dt").find((dt) => dt.textContent === "线路").nextElementSibling.textContent;
    const rows = page.document.querySelectorAll("[data-products] tr[data-key]");
    assert.equal(rows.length, expected.size);
    for (const row of rows) {
      assert.equal(row.querySelectorAll("td")[6].textContent, expected.get(row.querySelector(".prov-sub").textContent));
    }
    const mobile = page.document.querySelectorAll("[data-mobile-products] article");
    assert.equal(mobile.length, expected.size);
    for (const card of mobile) {
      assert.equal(routeIn(card), expected.get(card.querySelector("h3").textContent));
    }
    page.document.querySelectorAll("[data-products] [data-select]").forEach((input) => page.check(input));
    page.click("[data-open-compare]");
    const compared = page.document.querySelectorAll("[data-compare-grid] article");
    assert.equal(compared.length, expected.size);
    for (const card of compared) {
      assert.equal(routeIn(card), expected.get(card.querySelector("p").textContent));
    }
  });
  await t.test("an older Reader catalog link is a source action on desktop and mobile", async () => {
    const category = "https://example.invalid/store/local";
    const product = { ...payload.products[0], adapter: "aaitr_store", stockCount: null,
      orderUrl: category, sourceUrl: "https://example.invalid/store/main",
      raw: { strategy: "reader_snapshot", sourcePageUrl: category, stockLabel: "In Stock" },
      evidenceLevel: { value: "snapshot", label: "第三方快照", className: "is-snapshot" },
      riskTags: ["order-only", "stock-unstated"].map((value) => ({ value, label: value, severity: "medium" }))
    };
    page.click("[data-refresh]");
    await settle("success", { ...payload, products: [product] });
    for (const view of ["[data-products]", "[data-mobile-products]"]) {
      const link = page.document.querySelector(`${view} a.link`);
      assert.equal(link.textContent.trim(), "查看源");
      assert.equal(link.getAttribute("href"), category);
      assert.doesNotMatch(page.text(view), /order-only/);
      assert.match(page.text(view), /stock-unstated/);
    }
  });
  await t.test("price filter options and rows distinguish unpriced products from free ones", async () => {
    const products = [
      ["Unpriced plan", null], ["Blank plan", ""], ["Omitted plan", undefined],
      ["Free plan", 0], ["Five plan", "5"], ["Ten plan", 10]
    ].map(([name, priceValue]) => ({ ...payload.products[0], id: name, name, priceValue }));
    page.click("[data-refresh]");
    await settle("success", { ...payload, summary: { ...payload.summary, total: 6, available: 6 }, products });

    const selector = "[data-filter-price]";
    for (const select of page.document.querySelectorAll(selector)) {
      assert.equal(select.querySelector('[value="under-5"]').textContent, "≤ 5 (2)");
      assert.equal(select.querySelector('[value="unknown"]').textContent, "未标价 (3)");
      assert.equal(select.querySelector('[value="5-10"]').textContent, "5-10 (1)");
    }
    for (const [band, names] of [
      ["under-5", ["Five plan", "Free plan"]],
      ["unknown", ["Blank plan", "Omitted plan", "Unpriced plan"]],
      ["5-10", ["Ten plan"]]
    ]) {
      page.change(selector, band);
      assert.equal(page.text("[data-result-count]"), `显示 ${names.length} / 6 条`);
      for (const view of ["[data-products]", "[data-mobile-products]"]) {
        const rendered = products.filter(({ name }) => page.text(view).includes(name)).map(({ name }) => name);
        assert.deepEqual(rendered.sort(), names);
      }
    }
    page.click("[data-filter-reset]");
  });
  await t.test("price ordering puts unpriced rows after every known price", async () => {
    const products = [
      ["Blank", ""], ["Whitespace", "  "], ["Missing", null], ["Unparseable", "TBD"],
      ["High", 1_000_000], ["Paid", "5"], ["Free", 0]
    ].map(([name, priceValue]) => ({ ...payload.products[0], id: name, name, priceValue,
      price: ["Free", "Paid", "High"].includes(name) ? `$${priceValue} USD/月` : null }));
    page.click("[data-refresh]");
    await settle("success", { ...payload, summary: { ...payload.summary, total: 7, available: 7 }, products });

    for (const sort of ["price", "recommend"]) {
      page.change("[data-sort]", sort);
      for (const selector of ["[data-products] .prov-sub", "[data-mobile-products] h3"]) {
        const names = [...page.document.querySelectorAll(selector)].map((node) => node.textContent.trim());
        assert.deepEqual(names.slice(0, 3), ["Free", "Paid", "High"], `${sort}: ${selector}`);
        assert.deepEqual(names.slice(3).sort(), ["Blank", "Missing", "Unparseable", "Whitespace"]);
      }
    }
  });


  await t.test("price sorting compares recurring quotes only within a currency", async () => {
    const quotes = [
      ["usd-month", "$8.00 USD Monthly", 8], ["cny-month", "¥51 CNY/月缴", 51],
      ["usd-year", "$60 USD/Annually", 60], ["cny-quarter", "¥120 CNY/每季", 120],
      ["from", "起 ¥1 CNY/每月", 1], ["trial", "¥2 CNY", 2], ["missing", null, null]
    ];
    const products = quotes.map(([id, price, priceValue]) => ({ ...payload.products[0], id, name: id, price, priceValue }));
    page.click("[data-refresh]");
    await settle("success", { ...payload, summary: { ...payload.summary, total: 7, available: 7 }, products });
    for (const sort of ["price", "recommend"]) {
      page.change("[data-sort]", sort);
      for (const selector of ["[data-products] .prov-sub", "[data-mobile-products] h3"]) {
        const names = page.document.querySelectorAll(selector).map((n) => n.textContent.trim());
        assert.deepEqual(names, ["cny-quarter", "cny-month", "usd-year", "usd-month", "from", "trial", "missing"]);
      }
    }
    for (const view of ["[data-products]", "[data-mobile-products]"]) {
      assert.match(page.text(view), /¥120 CNY\/每季/);
      assert.match(page.text(view), /月均 40 CNY/);
    }
  });
  await t.test("price controls name the grouping and filter units", () => {
    assert.match(page.text('[data-sort] option[value="price"]'), /币种.*月均/);
    assert.match(page.document.querySelector("[data-filter-price]").closest("label").textContent, /原始标价/);
  });

  await t.test("filter counts predict rows in the active category and other filters", async () => {
    const rows = [
      ["Home Alpha East", "Alpha", "East", "available", 3], ["Home Alpha West", "Alpha", "West", "unavailable", 11],
      ["Home Beta East", "Beta", "East", "available", 9], ["Native Alpha East", "Alpha", "East", "available", 3],
      ["Native Gamma South", "Gamma", "South", "available", 30]
    ];
    const products = rows.map(([name, provider, region, status, priceValue]) => ({
      ...payload.products[0], id: name, name, provider, region, status, priceValue,
      route: name.startsWith("Home") ? "home broadband" : "native IP",
      stockCount: status === "available" ? 3 : 0
    }));
    const load = async (items) => {
      page.click("[data-refresh]");
      await settle("success", { ...payload, products: items, summary: { ...payload.summary, total: items.length,
        available: items.filter((p) => p.status === "available").length, unavailable: items.filter((p) => p.status === "unavailable").length } });
    };
    const options = (key) => [...page.document.querySelectorAll(`[data-filter-${key}] option`)]
      .filter((opt) => opt.getAttribute("value") !== "").map((opt) => opt.textContent).sort();
    const count = (s) => assert.equal(page.text("[data-result-count]"), s);
    await load(products);
    assertCategoryState(page, "all");
    page.click('.dist-row[data-category="home"]');
    assertCategoryState(page, "home");
    count("显示 3 / 3 条");
    assert.deepEqual(options("provider"), ["Alpha (2)", "Beta (1)"]);
    assert.deepEqual(options("region"), ["East (2)", "West (1)"]);
    assert.deepEqual(options("price"), ["10-20 (1)", "5-10 (1)", "≤ 5 (1)"].sort());
    page.change("[data-filter-region]", "East");
    assert.deepEqual(options("provider"), ["Alpha (1)", "Beta (1)"]);
    assert.deepEqual(options("status"), ["可订购 (2)"]);
    assert.deepEqual(options("region"), ["East (2)", "West (1)"], "the current field still offers its alternatives");
    page.change("[data-filter-provider]", "Beta");
    count("显示 1 / 3 条");
    page.click('.cat[data-category="native"]');
    assertCategoryState(page, "native");
    count("显示 0 / 2 条");
    assert.equal(page.document.querySelector("[data-filter-provider]").value, "Beta");
    assert.deepEqual(options("provider"), ["Alpha (1)", "Beta (0)"], "keep an active incompatible choice visible");
    page.click("[data-filter-reset]");
    count("显示 2 / 2 条");
    assert.deepEqual(options("provider"), ["Alpha (1)", "Gamma (1)"]);
    const input = page.document.querySelector("[data-search]");
    page.input("[data-search]", "Gamma");
    await new Promise((resolve) => setTimeout(resolve, 240));
    assert.equal(input.value, "Gamma");
    count("显示 1 / 2 条");
    assert.deepEqual(options("region"), ["South (1)"]);
    page.click("[data-filter-reset]");
    await load(products.slice(0, 3));
    assertCategoryState(page, "all");
    count("显示 3 / 3 条");
    assert.deepEqual(options("provider"), ["Alpha (2)", "Beta (1)"], "recompute after a refresh removes the active category");
  });

  await t.test("literal all provider and region names remain selectable", async () => {
    const products = [["Plan A", "all", "North"], ["Plan B", "Blue", "all"], ["Plan C", "Blue", "West"]]
      .map(([name, provider, region]) => ({ ...payload.products[0], id: name, name, provider, region }));
    page.click("[data-refresh]");
    await settle("success", { ...payload, products, summary: { ...payload.summary, total: 3, available: 3 } });
    page.click("[data-filter-reset]");
    for (const [key, expected] of [["provider", "Plan A"], ["region", "Plan B"]]) {
      const selector = `[data-filter-${key}]`;
      const options = page.document.querySelectorAll(`${selector} option`);
      assert.equal(options[0].getAttribute("value"), "");
      assert.deepEqual(options.filter((o) => o.getAttribute("value") === "all").map((o) => o.textContent), ["all (1)"]);
      page.change(selector, "all");
      assert.equal(page.submitFrom("[data-search]"), true);
      assert.equal(page.text("[data-result-count]"), "显示 1 / 3 条");
      assert.deepEqual(page.document.querySelectorAll("[data-products] .prov-sub").map((n) => n.textContent), [expected]);
      page.click("[data-filter-reset]");
      assert.equal(page.document.querySelector(selector).value, "");
      assert.equal(page.text("[data-result-count]"), "显示 3 / 3 条");
    }
  });

  await t.test("a failed reload does not widen dropdown filters when the inventory returns", async () => {
    const first = { ...payload.products[0], id: "first", sourceId: "vendor-a", provider: "Vendor A", region: "East", priceValue: 5 };
    const second = { ...payload.products[0], id: "second", sourceId: "vendor-b", provider: "Vendor B", region: "West", priceValue: 20, status: "unknown", stockCount: null, orderUrl: null };
    const snapshot = { ...payload, sourceCount: 2, summary: { ...payload.summary, total: 2, available: 1, unknown: 1 }, products: [first, second] };
    const choices = { provider: "Vendor A", region: "East", status: "available", price: "under-5" };
    const reload = async (kind, data) => {
      page.click("[data-refresh]");
      await settle(kind, data);
    };

    await reload("success", snapshot);
    for (const [key, value] of Object.entries(choices)) page.change(`[data-filter-${key}]`, value);
    assert.equal(page.text("[data-result-count]"), "显示 1 / 2 条");

    await reload("http");
    assert.match(page.text("[data-products]"), /当前库存未知/);
    assert.doesNotMatch(page.text("[data-filter-provider]"), /Vendor A/);
    await reload("success", snapshot);
    for (const [key, value] of Object.entries(choices)) {
      assert.equal(page.document.querySelector(`[data-filter-${key}]`).value, value, key);
    }
    assert.equal(page.text("[data-result-count]"), "显示 1 / 2 条");
    for (const view of ["[data-products]", "[data-mobile-products]"]) {
      assert.match(page.text(view), /Vendor A/);
      assert.doesNotMatch(page.text(view), /Vendor B/);
    }

    // A successful snapshot, unlike an HTTP failure, can remove options.
    await reload("success", { ...payload, summary: { ...payload.summary, available: 0, unknown: 1 }, products: [second] });
    for (const key of Object.keys(choices)) assert.equal(page.document.querySelector(`[data-filter-${key}]`).value, "", key);
    assert.equal(page.text("[data-result-count]"), "显示 1 / 1 条");
    assert.match(page.text("[data-products]"), /Vendor B/);
  });

  await t.test("a category survives an unavailable snapshot until a successful refresh removes it", async () => {
    const home = { ...payload.products[0], id: "home-plan", name: "Home broadband plan" };
    const other = { ...payload.products[0], id: "other-plan", name: "Other plan" };
    const reload = async (kind, products) => {
      page.click("[data-refresh]");
      await settle(kind, products && {
        ...payload,
        summary: { ...payload.summary, total: products.length, available: products.length },
        products
      });
    };

    await reload("success", [home, other]);
    page.click('.cat[data-category="home"]');
    assert.equal(page.text("[data-title-category]"), "真家宽");
    for (const kind of ["http", "network"]) {
      await reload(kind);
      for (const view of ["[data-products]", "[data-mobile-products]"]) {
        assert.match(page.text(view), /当前库存未知/);
        assert.doesNotMatch(page.text(view), /Home broadband plan/);
      }
    }

    await reload("success", [other, home]);
    assertCategoryState(page, "home");
    assert.equal(page.text("[data-title-category]"), "真家宽");
    assert.ok(page.document.querySelector('.cat[data-category="home"]').classList.contains("is-active"));
    for (const view of ["[data-products]", "[data-mobile-products]"]) {
      assert.match(page.text(view), /Home broadband plan/);
      assert.doesNotMatch(page.text(view), /Other plan/);
    }

    await reload("success", [other]);
    assert.equal(page.text("[data-title-category]"), "全部产品");
    assert.match(page.text("[data-products]"), /Other plan/);
  });

  // Exercise the actual detail toggle, mobile cards and comparison dialog.
  const refundCases = [
    ["A", "特殊产品，仅退网站余额", "特殊产品，仅退网站余额"],
    ["B", "特殊产品，无", "特殊产品，无"],
    ["C", "48 小时内，仅限 A & B", "48 小时内，仅限 A & B"],
    ["D", null, "本条记录未收录"],
    ["E", { label: "未核实" }, "本条记录未收录"]
  ];
  const durations = new Map([["A", "一天试用, \b每用户限购一次"], ["B", "一天试用"], ["C", "A < B & C"], ["E", { label: "未核实" }]]);
  const expectedDurations = new Map([["A", "一天试用, 每用户限购一次"], ["B", "一天试用"], ["C", "A < B & C"]]);
  const refundProducts = refundCases.map(([id, terms]) => ({
    ...payload.products[0], id, name: id,
    raw: terms === null ? undefined : { features: { 退款: terms, 时长: durations.get(id) } }
  }));
  for (const view of ["desktop details", "mobile cards", "comparison"]) {
    await t.test(`refund terms stay attached to their own plan in ${view}`, async () => {
      page.click("[data-refresh]");
      await settle("success", { ...payload, products: refundProducts,
        summary: { total: refundProducts.length, available: refundProducts.length } });
      let cards;
      if (view === "desktop details") {
        for (const [id] of refundCases) page.clickInTable(`[aria-label="${id}的产品详情"]`);
        cards = page.document.querySelectorAll(".row-detail");
      } else if (view === "mobile cards") {
        cards = page.document.querySelectorAll(".mobile-product-card");
      } else {
        for (const box of page.document.querySelectorAll("[data-mobile-products] input[data-select]")) page.check(box);
        page.click("[data-open-compare]");
        cards = page.document.querySelectorAll(".compare-card");
      }
      assert.equal(cards.length, refundProducts.length);
      for (const card of cards) {
        const cells = new Map(card.querySelectorAll("dt").map((dt) => [dt.textContent, dt.nextElementSibling.textContent]));
        const id = cells.get("产品") ?? card.querySelector(view === "comparison" ? "p" : "h3").textContent;
        assert.equal(cells.get("退款条款（来源记录）"), refundCases.find(([key]) => key === id)[2], id);
        assert.equal(cells.get("时长（来源记录）"), expectedDurations.get(id), id);
      }
      if (view === "comparison") page.document.querySelector("[data-compare-dialog]").close();
    });
  }

  await t.test("stock quantity is independent of orderability in all inventory views", async () => {
    const cases = [
      ["Unavailable unreported", "unavailable", null, "未注明", "不可订购"],
      ["Unavailable empty", "unavailable", 0, "0", "不可订购"],
      ["Unavailable remaining", "unavailable", 7, "7", "不可订购"],
      ["Unavailable omitted", "unavailable", undefined, "未注明", "不可订购"],
      ["Available remaining", "available", 7, "7", "可订购"],
      ["Available order only", "available", null, "未注明", "可订购"],
      ["Available omitted", "available", undefined, "未注明", "可订购"],
      ["Unknown", "unknown", null, "未注明", "未知"],
      ["Unknown remaining", "unknown", 4, "4", "未知"],
      ["Blocked", "blocked", null, "未注明", "被阻断"],
      ["Failed", "error", null, "未注明", "抓取失败"]
    ];
    const products = cases.map(([name, status, stockCount, quantity, statusLabel], i) => ({
      id: `fixture-${i}`, name, status, statusLabel,
      ...(stockCount === undefined ? {} : { stockCount }),
      sourceId: "synthetic", provider: "Synthetic only", category: "pending",
      adapter: "synthetic", sourceUrl: "https://example.invalid/catalog",
      orderUrl: status === "available" ? "https://example.invalid/order" : null,
      fetchedAt: payload.generatedAt, evidence: "Offline fixture",
      evidenceLevel: {
        unavailable: { value: "unavailable", label: "不可订购", className: "is-unavailable" },
        available: stockCount > 0
          ? { value: "stock-count", label: `精确库存 ${quantity}`, className: "is-count" }
          : { value: "official-order", label: "官方订购入口", className: "is-official" },
        unknown: { value: "unverified", label: "证据待核验", className: "is-unknown" },
        blocked: { value: "blocked", label: "直连受阻", className: "is-blocked" },
        error: { value: "error", label: "抓取失败", className: "is-error" }
      }[status],
      riskTags: [{ value: "synthetic", label: "Offline fixture", severity: "low" }]
    }));
    const snapshot = {
      ...payload, schemaVersion: 1, products,
      summary: { total: products.length, available: 3, unavailable: 4, unknown: 2, blocked: 1, error: 1 }
    };
    const { validateSnapshot } = await import("./snapshot-validation.mjs");
    assert.deepEqual(validateSnapshot(snapshot), []);
    page.click("[data-refresh]");
    await settle("success", snapshot);
    page.click('[data-category="all"]');
    page.click("[data-filter-reset]");

    const expected = new Map(cases.map(([name, , , quantity, statusLabel]) => [name, [quantity, statusLabel]]));
    for (const [name] of cases) page.clickInTable(`[aria-label="${name}的产品详情"]`);
    const verify = (selector, nameIn) => {
      const cards = page.document.querySelectorAll(selector);
      assert.equal(cards.length, cases.length);
      for (const card of cards) {
        const cells = new Map(card.querySelectorAll("dt").map(dt => [dt.textContent, dt.nextElementSibling.textContent]));
        const name = nameIn(card, cells);
        assert.ok(expected.has(name), name);
        assert.deepEqual([cells.get("库存"), cells.get("状态")], expected.get(name), `${selector}: ${name}`);
      }
    };
    verify(".row-detail", (_, cells) => cells.get("产品"));
    verify(".mobile-product-card", card => card.querySelector("h3").textContent);
    for (const box of page.document.querySelectorAll("[data-mobile-products] input[data-select]")) page.check(box);
    page.click("[data-open-compare]");
    verify(".compare-card", card => card.querySelector("p").textContent);
    page.document.querySelector("[data-compare-dialog]").close();
  });

  const compareProducts = ["Old A", "Old B"].map(name => ({ ...payload.products[0], name, id: name }));
  const comparePayload = { ...payload, summary: { ...payload.summary, total: 2, available: 2 }, products: compareProducts };
  await t.test("selected plans can open their comparison from either inventory layout", async () => {
    page.click("[data-refresh]");
    const extra = { ...compareProducts[0], id: "C", name: "Other" };
    await settle("success", { ...comparePayload, products: [...compareProducts, extra],
      summary: { total: 3, available: 3 } });
    const desktop = "[data-products]", mobile = "[data-mobile-products]";
    const selectors = [desktop, mobile];
    const boxes = (selector) => page.document.querySelectorAll(`${selector} [data-select]`);
    const shortcuts = (selector) => page.document.querySelectorAll(`${selector} [data-compare-here]`);
    page.check(boxes(desktop).find((box) => box.getAttribute("aria-label").includes("Old A")));
    assert.equal(shortcuts(desktop).length + shortcuts(mobile).length, 0);
    page.check(boxes(mobile).find((box) => box.getAttribute("aria-label").includes("Old B")));
    for (const selector of selectors) {
      assert.equal(shortcuts(selector).length, 2);
      page.click(`${selector} [data-compare-here]`);
      assert.deepEqual(page.document.querySelectorAll(".compare-card").map((card) => card.querySelector("p").textContent), ["Old A", "Old B"]);
      page.document.querySelector("[data-compare-dialog]").close();
    }
    // Filtering away one chosen row must leave both in the comparison.
    page.input("[data-search]", "Old A");
    await new Promise((resolve) => setTimeout(resolve, 240));
    assert.equal(shortcuts(desktop).length, 1);
    page.click(`${desktop} [data-compare-here]`);
    assert.equal(page.document.querySelectorAll(".compare-card").length, 2);
    page.document.querySelector("[data-compare-dialog]").close();
    page.click("[data-clear-compare]");
    assert.equal(shortcuts(desktop).length + shortcuts(mobile).length, 0);
    page.click("[data-filter-reset]");
  });
  for (const kind of ["success", "http"]) {
    await t.test(`an authoritative refresh ${kind} invalidates an open comparison`, async () => {
      const dialog = page.document.querySelector("[data-compare-dialog]");
      page.click("[data-refresh]");
      await settle("success", comparePayload);
      for (const box of page.document.querySelectorAll("[data-mobile-products] input[data-select]")) {
        page.check(box);
      }
      assert.equal(page.text("[data-selected-count]"), "2");
      // Users can open the comparison while a requested refresh is pending.
      page.click("[data-refresh]");
      page.click("[data-open-compare]");
      assert.equal(dialog.open, true);
      assert.match(page.text("[data-compare-grid]"), /Old A/);
      assert.match(page.text("[data-compare-grid]"), /Old B/);

      await settle(kind);
      assert.equal(page.text("[data-selected-count]"), "0");
      assert.equal(dialog.open, false, "the invalidated snapshot must not remain on screen");
      assert.equal(page.text("[data-compare-grid]"), "");
    });
  }

  await t.test("a superseded refresh cannot invalidate a comparison of the current snapshot", async () => {
    page.click("[data-refresh]");
    const older = requests.shift();
    page.click("[data-refresh]");
    await settle("success", comparePayload);
    for (const box of page.document.querySelectorAll("[data-mobile-products] input[data-select]")) {
      page.check(box);
    }
    page.click("[data-open-compare]");
    older.reject(new TypeError("superseded request failed"));
    await new Promise(setImmediate);
    const dialog = page.document.querySelector("[data-compare-dialog]");
    assert.equal(dialog.open, true);
    assert.match(page.text("[data-compare-grid]"), /Old A/);
    assert.match(page.text("[data-compare-grid]"), /Old B/);
    assert.equal(page.text("[data-selected-count]"), "2");
    dialog.close();
  });

  await t.test("a superseded response body cannot overwrite the latest snapshot", async () => {
    page.click("[data-refresh]");
    const older = requests.shift();
    let finishBody;
    older.resolve({ ok: true, json: () => new Promise((resolve) => { finishBody = resolve; }) });
    await new Promise(setImmediate); // Headers arrived, but the old JSON is still pending.

    page.click("[data-refresh]");
    const products = [{ ...payload.products[0], name: "Latest snapshot" }];
    await settle("success", { ...payload, generatedAt: new Date(now).toISOString(), products });
    finishBody(payload);
    await new Promise(setImmediate);
    for (const view of ["[data-products]", "[data-mobile-products]"]) {
      assert.match(page.text(view), /Latest snapshot/);
      assert.doesNotMatch(page.text(view), /Synthetic product/);
    }
  });

  await t.test("an older network failure cannot clear a newer successful refresh", async () => {
    page.click("[data-refresh]");
    const older = requests.shift();
    page.click("[data-refresh]");
    await settle("success", { ...payload, generatedAt: new Date(now).toISOString() });
    older.reject(new TypeError("superseded request failed"));
    await new Promise(setImmediate);
    assertSuccess();
  });

  await t.test("an older success cannot clear the latest refresh error", async () => {
    page.click("[data-refresh]");
    const older = requests.shift();
    page.click("[data-refresh]");
    await settle("http");
    older.resolve(new Response(JSON.stringify(payload)));
    await new Promise(setImmediate);
    assertUnavailable(page);
    assert.match(page.text("[data-products]"), /HTTP 503/);
  });
  await t.test("a plan name with an unpaired surrogate cannot hide the whole inventory", async () => {
    const names = ["Control 🚀", "High \ud83d", "Low \ude80"];
    const products = names.map((name, index) => ({ ...payload.products[0], id: String(index), name }));
    page.click("[data-refresh]");
    await settle("success", { ...payload, summary: { total: 3, available: 3 }, products });
    assert.equal(page.text("[data-result-count]"), "显示 3 / 3 条");
    for (const view of ["[data-products]", "[data-mobile-products]"]) {
      const boxes = [...page.document.querySelectorAll(view + " input[data-select]")];
      assert.equal(boxes.length, 3);
      const keys = boxes.map((box) => box.dataset.select);
      assert.equal(new Set(keys).size, 3);
      for (const name of names) {
        assert.ok(keys.some((key) => key.split("|")[3] === encodeURIComponent(name.toWellFormed())));
      }
    }
  });
  assert.equal(requests.length, 0);
});
