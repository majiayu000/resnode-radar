import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const monitorPath = fileURLToPath(new URL("./monitor.mjs", import.meta.url));
const validatorPath = fileURLToPath(new URL("./validate-monitor-data.mjs", import.meta.url));
const sourceUrl = "https://www.vircs.com/products/1";
const offHost = "https://www.nodemach.com/products";
const product = { id: 1, name: "Offline VPS", payable: true, status: "active" };
const productHtml = (data = { data: product, available: 3 }) =>
  `<script data-page="app" type="application/json">${JSON.stringify({ props: { data } })}</script>`;

const mockFetch = `
import { readFileSync, writeFileSync } from "node:fs";
const routes = JSON.parse(readFileSync("routes.json", "utf8"));
const calls = [];
globalThis.fetch = async (input, options, redirects = 0) => {
  const url = String(input);
  calls.push({ url, redirect: options.redirect });
  writeFileSync("calls.json", JSON.stringify(calls));
  const route = routes[url];
  if (!route) throw new Error("Unexpected offline request: " + url);
  if (route.error) throw new Error(route.error);
  const status = route.status ?? 200;
  if (options.redirect === "follow" && [301, 302, 303, 307, 308].includes(status) && route.location) {
    if (redirects === 20) throw new TypeError("fetch failed: too many redirects");
    return globalThis.fetch(new URL(route.location, url).href, options, redirects + 1);
  }
  const response = new Response(route.body ?? "", {
    status,
    headers: { ...route.headers, ...(route.location ? { location: route.location } : {}) }
  });
  Object.defineProperty(response, "url", { value: url });
  return response;
};
`;

function runMonitor(routes, overrides = {}, peers = []) {
  const dir = mkdtempSync(join(tmpdir(), "resnode-vircs-test-"));
  try {
    mkdirSync(join(dir, "monitor"));
    const source = {
      id: "offline-vircs",
      provider: "VIRCS",
      category: "home",
      adapter: "vircs_inertia_product",
      url: sourceUrl,
      ...overrides
    };
    writeFileSync(join(dir, "monitor/sources.json"), JSON.stringify([source, ...peers.map((peer) => ({ ...source, ...peer }))]));
    writeFileSync(join(dir, "routes.json"), JSON.stringify(routes));
    writeFileSync(join(dir, "mock-fetch.mjs"), mockFetch);
    execFileSync(process.execPath, ["--import", join(dir, "mock-fetch.mjs"), monitorPath], {
      cwd: dir,
      env: { ...process.env, MONITOR_FETCH_RETRIES: "0", MONITOR_CONCURRENCY: "1" }
    });
    execFileSync(process.execPath, [validatorPath, "--check-sources"], { cwd: dir });
    return {
      payload: JSON.parse(readFileSync(join(dir, "data/products.json"), "utf8")),
      calls: JSON.parse(readFileSync(join(dir, "calls.json"), "utf8"))
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [label, body, status = 200] of [
  ["empty product payload", productHtml({ data: {} })],
  ["valid zero stock product", productHtml({ data: product, available: 0 })],
  ["valid positive stock product", productHtml()],
  ["non-Inertia HTML", "Provider landing page"],
  ["HTTP 403 anti-bot response", "Cloudflare Ray ID", 403],
  ["HTTP 503 failure", "Unavailable", 503]
]) {
  test(`off-host redirect with ${label} is an error with redirect evidence`, () => {
    const { payload, calls } = runMonitor({
      [sourceUrl]: { status: 302, location: offHost },
      [offHost]: { body, status }
    });
    const record = payload.products[0];
    assert.deepEqual(calls.map((call) => call.url), [sourceUrl, offHost]);
    assert.equal(record.status, "error");
    assert.equal(record.stockCount, null);
    assert.equal(record.finalUrl, offHost);
    assert.equal(record.httpStatus, status);
    assert.match(record.evidence, /VIRCS.*redirect/i);
    assert.ok(record.evidence.includes(sourceUrl));
    assert.ok(record.evidence.includes(offHost));
    assert.equal(record.evidenceLevel.value, "error");
    assert.equal(payload.summary.error, 1);
    assert.equal(payload.summary.unavailable, 0);
  });
}

for (const name of [undefined, null, "", " \n\t"]) {
  test(`missing product name (${JSON.stringify(name)}) cannot claim zero stock`, () => {
    const { payload } = runMonitor({ [sourceUrl]: { body: productHtml({ data: { ...product, name }, available: 0 }) } });
    assert.equal(payload.products[0].status, "error");
    assert.equal(payload.products[0].stockCount, null);
    assert.match(payload.products[0].evidence, /product name/i);
  });
}

for (const available of [undefined, null, "", " \n", false, [], {}, "invalid", -1, 1.5]) {
  test(`missing or invalid inventory (${JSON.stringify(available)}) stays unknown`, () => {
    const { payload } = runMonitor({ [sourceUrl]: { body: productHtml({ data: product, available }) } });
    assert.equal(payload.products[0].status, "error");
    assert.equal(payload.products[0].stockCount, null);
    assert.match(payload.products[0].evidence, /available/i);
  });
}

for (const available of [0, 3, "0", "3"]) {
  test(`named same-host product preserves explicit inventory ${JSON.stringify(available)}`, () => {
    const finalUrl = "https://www.vircs.com/products/1?language=en";
    const { payload } = runMonitor({
      [sourceUrl]: { status: 301, location: finalUrl },
      [finalUrl]: { body: productHtml({ data: product, available }) }
    });
    const record = payload.products[0];
    assert.equal(record.name, product.name);
    assert.equal(record.stockCount, Number(available));
    assert.equal(record.status, Number(available) > 0 ? "available" : "unavailable");
    assert.equal(record.finalUrl, finalUrl);
    assert.equal(record.httpStatus, 200);
  });
}

test("VIRCS does not round a fractional inventory token into a stock observation", () => {
  // Tokens are literal JSON, including quoted numeric strings and unquoted
  // numbers: JSON.stringify(Number(token)) would erase the defect in the fixture.
  const cases = [
    ["1.0000000000000001", null], ['"1.0000000000000001"', null],
    ["9007199254740990.5", null], ['"9007199254740990.5"', null],
    ["1e-999", null], ['"1e-999"', null], ["-1e-999", null], ['"0x10"', null],
    ["3", 3], ['" 003 "', 3], ["3.00", 3], ['"+3.00"', 3], ["30e-1", 3],
    ["0.001e3", 1], ['"0.000e-999"', 0], ["0", 0], ["9007199254740991", Number.MAX_SAFE_INTEGER]
  ];
  const sources = cases.map((_, i) => ({ id: "case-" + i, url: "https://fixture.invalid/products/case-" + i }));
  const routes = Object.fromEntries(cases.map(([token], i) => [sources[i].url, {
    body: productHtml({ data: product, available: "TOKEN" }).replace('"TOKEN"', token)
  }]));
  const { payload } = runMonitor(routes, sources[0], sources.slice(1));
  const bySource = new Map(payload.products.map((row) => [row.sourceId, row]));
  for (const [i, [token, count]] of cases.entries()) {
    const row = bySource.get(sources[i].id);
    assert.equal(row.stockCount, count, token);
    assert.equal(row.status, count === null ? "error" : count === 0 ? "unavailable" : "available", token);
    assert.equal(row.httpStatus, 200, token);
    assert.equal(row.finalUrl, sources[i].url, token);
    if (count === null) {
      assert.equal(row.orderUrl, null, token);
      assert.equal(row.evidenceLevel.value, "error", token);
      assert.match(row.evidence, /available/i, token);
    }
  }
});

test("an unsafe VIRCS count cannot block publication of a healthy sibling", () => {
  const sources = ["unsafe-number", "unsafe-text", "healthy"].map((id) => ({
    id, url: `https://fixture.invalid/products/${id}`
  }));
  const counts = [Number.MAX_SAFE_INTEGER + 1, "9007199254740993", Number.MAX_SAFE_INTEGER];
  const routes = Object.fromEntries(sources.map(({ url }, i) => [
    url, { body: productHtml({ data: product, available: counts[i] }) }
  ]));
  const { payload } = runMonitor(routes, sources[0], sources.slice(1));
  assert.deepEqual(payload.summary, { total: 3, available: 1, unavailable: 0, unknown: 0, blocked: 0, error: 2 });
  const bySource = new Map(payload.products.map((row) => [row.sourceId, row]));
  for (const { id, url } of sources.slice(0, 2)) {
    const row = bySource.get(id);
    assert.equal(row.status, "error");
    assert.equal(row.stockCount, null);
    assert.equal(row.evidenceLevel.value, "error");
    assert.match(row.evidence, /available/i);
    assert.equal(row.httpStatus, 200);
    assert.equal(row.finalUrl, url);
  }
  assert.equal(bySource.get("healthy").status, "available");
  assert.equal(bySource.get("healthy").stockCount, Number.MAX_SAFE_INTEGER);
});

test("VIRCS anti-bot, HTTP, transport and parse failures preserve null inventory", () => {
  for (const [route, status] of [
    [{ body: "Cloudflare Ray ID" }, "blocked"],
    [{ status: 403, body: "cf_chl challenge" }, "blocked"],
    [{ status: 503, body: "Unavailable" }, "error"],
    [{ error: "Offline transport failure" }, "error"],
    [{ body: "Not a product page" }, "error"]
  ]) {
    const { payload } = runMonitor({ [sourceUrl]: route });
    assert.equal(payload.products[0].status, status);
    assert.equal(payload.products[0].stockCount, null);
    assert.ok(payload.products[0].error);
  }
});

test("other providers retain off-host redirects and order-entry parsing", () => {
  const { payload, calls } = runMonitor({
    [sourceUrl]: { status: 302, location: offHost },
    [offHost]: { body: '<div id="products"><div class="card"><h4>Offline VPS</h4><a href="/cart.php?a=add&pid=1">Order</a></div></div>' }
  }, { adapter: "whmcs_group", provider: "Offline provider" });
  assert.equal(calls[0].redirect, "follow");
  assert.equal(payload.products[0].status, "available");
  assert.equal(payload.products[0].finalUrl, offHost);
});

for (const [name, expected] of [
  ["Native IP VPS", false],
  ["International transit VPS", false],
  ["普通 VPS", false],
  ["家宽NAT端口", true],
  ["IPv4 NAT VPS", true],
  ["NAT64 VPS", true],
  ["CGNAT VPS", true],
  ["SNAT VPS", true],
  ["DNAT VPS", true],
  ["共享 IPv4", true],
  ["Shared IPv4", true]
]) {
  test(`NAT/shared risk follows network terms in the plan name: ${name}`, () => {
    const { payload } = runMonitor({
      [sourceUrl]: { body: productHtml({ data: { ...product, name }, available: 3 }) }
    });
    const row = payload.products[0];
    assert.equal(row.name, name);
    assert.equal(row.status, "available");
    assert.equal(row.riskTags.some((tag) => tag.value === "nat-shared"), expected);
  });
}

for (const [label, total, price, priceValue] of [
  ["numeric zero", 0, "$0/月", 0],
  ["text zero", "0", "$0/月", 0],
  ["formatted zero", "0.00", "$0.00/月", 0],
  ["regular quote", 12.5, "$12.5/月", 12.5],
  ["missing", undefined, null, null],
  ["null", null, null, null],
  ["empty", "", null, null]
]) {
  test(`VIRCS preserves the distinction between zero and unquoted totals: ${label}`, () => {
    const { payload } = runMonitor({
      [sourceUrl]: { body: productHtml({ data: product, available: 3, total }) }
    });
    const row = payload.products[0];
    assert.equal(row.price, price);
    assert.equal(row.priceValue, priceValue);
    assert.equal(row.riskTags.some((tag) => tag.value === "price-missing"), priceValue === null);
  });
}

test("failed source records preserve their evidence URL without inventing a checkout URL", () => {
  const cases = [
    ["blocked", { status: 403, body: "Cloudflare Ray ID" }, "blocked", 403],
    ["http", { status: 503, body: "Service Unavailable" }, "error", 503],
    ["parse", { body: "Not a product page" }, "error", 200],
    ["transport", { error: "Offline transport failure" }, "error", null],
    ["healthy", { body: productHtml() }, "available", 200]
  ];
  const sources = cases.map(([id]) => ({ id, url: `https://fixture.invalid/products/${id}` }));
  const routes = Object.fromEntries(sources.map(({ url }, i) => [url, cases[i][1]]));
  const { payload } = runMonitor(routes, sources[0], sources.slice(1));
  const bySource = new Map(payload.products.map((row) => [row.sourceId, row]));
  for (const [i, [id, , status, httpStatus]] of cases.entries()) {
    const row = bySource.get(id);
    assert.equal(row.status, status, id);
    assert.equal(row.httpStatus, httpStatus, id);
    assert.equal(row.sourceUrl, sources[i].url, id);
    assert.equal(row.finalUrl, sources[i].url, id);
    assert.equal(row.orderUrl, status === "available" ? sources[i].url : null, id);
    if (status !== "available") {
      assert.equal(row.stockCount, null, id);
      assert.ok(row.error && row.evidence, id);
    }
  }
});

test("explicit challenge header classifies successful HTTP responses across catalog adapters", () => {
  const adapters = ["lagom_product_list", "zlidc_product_wrap", "vircs_inertia_product", "whmcs_group"];
  const cases = [["marked-ok", 200, true], ["marked-forbidden", 403, true], ["empty-ok", 200, false], ["unavailable", 503, false]];
  const fixtures = cases.flatMap(([label, status, marked]) => adapters.map((adapter) => ({
    id: label + "-" + adapter, url: "https://fixture.invalid/" + label + "/" + adapter, adapter, status, marked
  })));
  const sources = fixtures.map(({ id, url, adapter }) => ({ id, url, adapter }));
  const routes = Object.fromEntries(fixtures.map(({ url, status, marked }) => [url, {
    status, body: "", headers: marked ? { "cf-mitigated": "challenge" } : {}
  }]));
  const { payload, calls } = runMonitor(routes, sources[0], sources.slice(1));
  assert.deepEqual(calls.map((call) => call.url), sources.map((source) => source.url));
  assert.deepEqual(payload.summary, { total: 16, available: 0, unavailable: 0, unknown: 0, blocked: 8, error: 8 });
  for (const { id, status, marked } of fixtures) {
    const row = payload.products.find((product) => product.sourceId === id);
    assert.equal(row.httpStatus, status, id);
    assert.equal(row.status, marked ? "blocked" : "error", id);
    assert.equal(row.evidenceLevel.value, row.status, id);
    assert.equal(row.riskTags.some((tag) => tag.value === "direct-blocked"), marked, id);
    assert.equal(row.orderUrl, null, id);
  }
});

test("VIRCS counts only explicitly payable stocked plans as available", () => {
  const cases = [
    ["boolean-on", true, 2, "available", true],
    ["boolean-off", false, 2, "unavailable", false],
    ["text-off", "false", 2, "unavailable", false],
    ["text-zero", "0", 2, "unavailable", false],
    ["text-on", " TRUE ", 2, "available", true],
    ["text-one", "1", 2, "available", true],
    ["numeric-on", 1, 2, "available", true],
    ["numeric-off", 0, 2, "unavailable", false],
    ["missing", undefined, 2, "unknown", false],
    ["unrecognized", "pending", 2, "unknown", false],
    ["object", {}, 2, "unknown", false],
    ["sold-out", true, 0, "unavailable", true],
    ["zero-without-flag", undefined, 0, "unavailable", false]
  ];
  const sources = cases.map(([id]) => ({ id, url: `https://fixture.invalid/products/${id}` }));
  const routes = Object.fromEntries(cases.map(([, payable, available], i) => [
    sources[i].url, { body: productHtml({ data: { ...product, payable }, available }) }
  ]));
  const { payload } = runMonitor(routes, sources[0], sources.slice(1));
  assert.deepEqual(payload.summary, { total: 13, available: 4, unavailable: 6, unknown: 3, blocked: 0, error: 0 });
  const bySource = new Map(payload.products.map((row) => [row.sourceId, row]));
  for (const [i, [id, payable, count, status, hasOrderUrl]] of cases.entries()) {
    const row = bySource.get(id);
    assert.equal(row.status, status, id);
    assert.equal(row.stockCount, count, id);
    assert.equal(row.sourceUrl, sources[i].url, id);
    assert.equal(row.orderUrl, hasOrderUrl ? sources[i].url : null, id);
    assert.deepEqual(row.raw.payable, payable, id);
    assert.equal(row.statusLabel, status === "available" ? "可订购 · 2" : status === "unavailable" ? "不可订购" : "未知", id);
    assert.equal(row.riskTags.some((tag) => tag.value === "unknown-status"), status === "unknown", id);
  }
});

test("VIRCS never attributes another numeric product's inventory to the configured SKU", () => {
  // [configured path, observed path, payload ID, stock, expected status]
  const cases = [
    ["11", "11?lang=en", 11, 4, "available"],
    ["12", "12", 99, 5, "error"],
    ["13", "91", 91, 8, "error"],
    ["14", "92", 92, 0, "error"],
    ["15", "93", 15, 6, "error"],
    ["16", "016/?lang=en", "016", 2, "available"],
    ["legacy", "legacy", "legacy-plan", 2, "available"],
    ["17", "17", null, 4, "available"],
    ["18", "18", [18], 7, "error"],
    ["19", "19", 19, 0, "unavailable"]
  ];
  const base = "https://fixture.invalid/products/";
  const sources = cases.map(([id]) => ({ id, url: base + id }));
  const routes = {};
  for (const [id, final, productId, available] of cases) {
    if (id !== final) routes[base + id] = { status: 302, location: base + final };
    routes[base + final] = { body: productHtml({ data: { ...product, id: productId }, available }) };
  }
  const { payload } = runMonitor(routes, sources[0], sources.slice(1));
  assert.deepEqual(payload.summary, { total: 10, available: 4, unavailable: 1, unknown: 0, blocked: 0, error: 5 });
  const bySource = new Map(payload.products.map((row) => [row.sourceId, row]));
  for (const [id, final, , count, status] of cases) {
    const row = bySource.get(id);
    assert.equal(row.status, status, id);
    assert.equal(row.httpStatus, 200, id);
    assert.equal(row.sourceUrl, base + id, id);
    assert.equal(row.finalUrl, base + final, id);
    assert.equal(row.stockCount, status === "error" ? null : count, id);
    assert.equal(row.orderUrl, status === "error" ? null : base + id, id);
    if (status === "error") assert.match(row.evidence, /product identity does not match/, id);
  }
});
