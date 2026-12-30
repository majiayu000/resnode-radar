import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { normalizeProduct } from "../product.js";

const monitorPath = fileURLToPath(new URL("./monitor.mjs", import.meta.url));
const sourceUrl = "https://www.aaitr.com/store/srv";
const sitemapUrl = "https://www.aaitr.com/sitemap.xml";
const productHtml = '<div id="products"><div class="card"><h4>Offline VPS</h4><p>Plenty in Stock</p><a href="/cart.php?a=add&pid=1">Order Now</a></div></div>';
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
    headers: route.location ? { location: route.location } : {}
  });
  Object.defineProperty(response, "url", { value: url });
  return response;
};
`;

// Mock the renderer inside the subprocess. The selected path is deliberately
// a non-executable fixture, so this test cannot launch an installed browser.
const mockRenderer = `
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const rendered = JSON.parse(readFileSync("renderer.json", "utf8"));
childProcess.execFile = (file, args, options, callback) => {
  if (file !== process.env.AAITR_CHROME_BIN) throw new Error("Unexpected subprocess");
  if (rendered.error) callback(new Error(rendered.error));
  else callback(null, { stdout: rendered.body, stderr: "" });
};
syncBuiltinESMExports();
`;

function runMonitor(routes, overrides = {}, { validate = false, renderer = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "resnode-monitor-test-"));
  try {
    mkdirSync(join(dir, "monitor"));
    writeFileSync(join(dir, "monitor/sources.json"), JSON.stringify([{
      id: "offline-aaitr",
      provider: "AaITR",
      category: "home",
      adapter: "aaitr_store",
      url: sourceUrl,
      browserProbe: { enabled: false },
      readerSnapshot: { enabled: false },
      ...overrides
    }]));
    writeFileSync(join(dir, "routes.json"), JSON.stringify(routes));
    writeFileSync(join(dir, "calls.json"), "[]");
    const rendererPath = join(dir, "renderer.json");
    if (renderer) writeFileSync(rendererPath, JSON.stringify(renderer));
    writeFileSync(join(dir, "mock-fetch.mjs"), mockFetch + (renderer ? mockRenderer : ""));
    execFileSync(process.execPath, ["--import", join(dir, "mock-fetch.mjs"), monitorPath], {
      cwd: dir,
      env: {
        ...process.env, MONITOR_FETCH_RETRIES: "0", MONITOR_CONCURRENCY: "1",
        ...(renderer ? { AAITR_CHROME_BIN: rendererPath } : {})
      }
    });
    if (validate) execFileSync(process.execPath, [fileURLToPath(new URL("./validate-monitor-data.mjs", import.meta.url))], { cwd: dir });
    return {
      products: JSON.parse(readFileSync(join(dir, "data/products.json"), "utf8")).products,
      calls: JSON.parse(readFileSync(join(dir, "calls.json"), "utf8"))
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const unsafeUrls = [
  "https://aaitr.com.evil.com/store/phish",
  "https://www.aaitr.com.evil.com/store/phish",
  "https://aaitr.com@evil.com/store/phish",
  "http://aaitr.com@127.0.0.1/store/latest/meta-data",
  "https://reader@aaitr.com/store/phish",
  "https://reader:password@www.aaitr.com/store/phish",
  "//evil.com/store/phish",
  "ftp://aaitr.com/store/phish"
];

for (const url of unsafeUrls) {
  test(`discovery rejects ${url}`, () => {
    const { products, calls } = runMonitor({
      [sourceUrl]: { body: "No product cards" },
      [sitemapUrl]: { body: `<loc>${url}</loc>` },
      [url]: { body: productHtml }
    }, { discoveryUrls: [sitemapUrl] });
    assert.deepEqual(calls.map((call) => call.url), [sourceUrl, sitemapUrl]);
    assert.equal(products[0].status, "error");
    assert.equal(products[0].raw.attempts.at(-1).note, "0 AaITR URL(s) found");
  });
}

for (const candidate of [
  "https://aaitr.com/store/valid",
  "http://www.aaitr.com/store/valid",
  "HTTPS://AAITR.COM/store/valid",
  "//aaitr.com/store/valid",
  "/store/valid",
  "/cart.php?gid=7"
]) {
  test(`discovery accepts ${candidate}`, () => {
    const resolved = new URL(candidate, sitemapUrl).href;
    const { products, calls } = runMonitor({
      [sourceUrl]: { body: "No product cards" },
      [sitemapUrl]: { body: `<loc>${candidate}</loc>\n<loc>${candidate}</loc>` },
      [resolved]: { body: productHtml }
    }, { discoveryUrls: [sitemapUrl] });
    assert.deepEqual(calls.map((call) => call.url), [sourceUrl, sitemapUrl, resolved]);
    assert.equal(products[0].status, "available");
    assert.equal(products[0].raw.strategy, "discovered_http");
    assert.equal(products[0].orderUrl, new URL("/cart.php?a=add&pid=1", resolved).href);
  });
}

for (const location of unsafeUrls) {
  test(`direct HTTP rejects redirect to ${location}`, () => {
    const { products, calls } = runMonitor({
      [sourceUrl]: { status: 302, location },
      [new URL(location, sourceUrl).href]: { body: productHtml }
    });
    assert.deepEqual(calls.map((call) => call.url), [sourceUrl]);
    assert.equal(products[0].status, "error");
    assert.equal(products[0].raw.attempts[0].outcome, "error");
    assert.match(products[0].raw.attempts[0].error, /AaITR URL/);
  });
}

test("official redirects resolve relative paths and both allowed hostnames", () => {
  const relativeUrl = "https://www.aaitr.com/store/relative";
  const finalUrl = "http://aaitr.com/store/final";
  const { products, calls } = runMonitor({
    [sourceUrl]: { status: 301, location: "/store/relative" },
    [relativeUrl]: { status: 307, location: finalUrl },
    [finalUrl]: { body: productHtml }
  });
  assert.deepEqual(calls.map((call) => call.url), [sourceUrl, relativeUrl, finalUrl]);
  assert.equal(products[0].status, "available");
  assert.equal(products[0].finalUrl, finalUrl);
  assert.equal(products[0].orderUrl, "http://aaitr.com/cart.php?a=add&pid=1");
});

test("a later redirect cannot leave an allowed hostname", () => {
  const nextUrl = "https://aaitr.com/store/next";
  const offHost = "https://evil.com/store/phish";
  const { products, calls } = runMonitor({
    [sourceUrl]: { status: 303, location: nextUrl },
    [nextUrl]: { status: 302, location: offHost },
    [offHost]: { body: productHtml }
  });
  assert.deepEqual(calls.map((call) => call.url), [sourceUrl, nextUrl]);
  assert.equal(products[0].status, "error");
  assert.match(products[0].raw.attempts[0].error, /AaITR URL/);
});

test("invalid configured official URLs fail before making any request", () => {
  for (const url of ["https://evil.com/store/phish", "https://reader@aaitr.com/store/phish", "not a URL"]) {
    const { products, calls } = runMonitor({ [url]: { body: productHtml } }, { url });
    assert.deepEqual(calls, []);
    assert.equal(products[0].status, "error");
    if (url === "not a URL") {
      assert.equal(products[0].sourceUrl, null);
      assert.equal(products[0].finalUrl, null);
    }
    assert.equal(products[0].raw.attempts[0].outcome, "error");
    assert.match(products[0].raw.attempts[0].error, /URL/);
  }
});

test("discovery does not read a sitemap redirected off the allowed hosts", () => {
  const offHost = "https://evil.com/sitemap.xml";
  const { products, calls } = runMonitor({
    [sourceUrl]: { body: "No product cards" },
    [sitemapUrl]: { status: 308, location: offHost },
    [offHost]: { body: "https://aaitr.com/store/injected" },
    "https://aaitr.com/store/injected": { body: productHtml }
  }, { discoveryUrls: [sitemapUrl] });
  assert.deepEqual(calls.map((call) => call.url), [sourceUrl, sitemapUrl]);
  assert.equal(products[0].status, "error");
  assert.equal(products[0].raw.attempts.at(-1).outcome, "error");
  assert.match(products[0].raw.attempts.at(-1).error, /AaITR URL/);
});

test("official redirect loops retain a bounded error", () => {
  const { products, calls } = runMonitor({ [sourceUrl]: { status: 302, location: sourceUrl } });
  assert.equal(calls.length, 21);
  assert.equal(products[0].status, "error");
  assert.match(products[0].raw.attempts[0].error, /redirect/i);
});

test("transport and HTTP failures keep their existing attempt evidence", () => {
  const failed = runMonitor({ [sourceUrl]: { error: "Offline transport failure" } });
  assert.equal(failed.products[0].status, "error");
  assert.equal(failed.products[0].raw.attempts[0].error, "Offline transport failure");
  const unavailable = runMonitor({ [sourceUrl]: { status: 503, body: "Unavailable" } });
  assert.equal(unavailable.products[0].raw.attempts[0].outcome, "http_error");
  assert.equal(unavailable.products[0].raw.attempts[0].httpStatus, 503);
});

test("Reader requests keep the separate third-party acquisition path", () => {
  const readerUrl = `https://r.jina.ai/${sourceUrl}`;
  const { products, calls } = runMonitor({
    [sourceUrl]: { body: "No product cards" },
    [readerUrl]: { status: 503 }
  }, { readerSnapshot: { enabled: true, urls: [sourceUrl] } });
  assert.equal(calls.at(-1).url, readerUrl);
  assert.equal(calls.at(-1).redirect, "follow");
  assert.equal(products[0].raw.attempts.at(-1).strategy, "reader_snapshot");
  assert.equal(products[0].raw.attempts.at(-1).outcome, "http_error");
});

const readerUrlForSource = `https://r.jina.ai/${sourceUrl}`;
const noCards = { body: "No product cards" };
const challenge = { body: "Cloudflare Ray ID" };
const readerEnabled = { readerSnapshot: { enabled: true, urls: [sourceUrl] } };
const fallbackUrl = "https://www.aaitr.com/store/secondary";

// Terminal diagnostics describe the same official observation as the row.
for (const [label, routes, options, expected] of [
  ["no catalog response", { [sourceUrl]: { error: "Synthetic transport failure" } },
    {}, /no official catalog response/],
  ["HTTP error", { [sourceUrl]: { status: 503 } },
    {}, /official catalog returned HTTP 503/],
  ["catalog parse error", { [sourceUrl]: noCards },
    {}, /no parseable product data/],
  ["last observed HTTP error survives transport failure", {
    [sourceUrl]: { status: 503 }, [fallbackUrl]: { error: "Synthetic transport failure" }
  }, { fallbackUrls: [fallbackUrl] }, /official catalog returned HTTP 503/],
  ["later HTTP error follows parse error", {
    [sourceUrl]: noCards, [fallbackUrl]: { status: 502 }
  }, { fallbackUrls: [fallbackUrl] }, /official catalog returned HTTP 502/],
  ["genuine official block remains authoritative", {
    [sourceUrl]: { status: 403, ...challenge }, [fallbackUrl]: { status: 503 }
  }, { fallbackUrls: [fallbackUrl] }, /anti-bot challenge/],
  ["Reader response is not an official response", {
    [sourceUrl]: { error: "Synthetic transport failure" }, [readerUrlForSource]: { status: 503 }
  }, readerEnabled, /no official catalog response/]
]) {
  test(`terminal evidence explains ${label}`, () => {
    const { products: [row] } = runMonitor(routes, options, { validate: true });
    assert.match(row.evidence, expected);
    assert.equal(row.error, row.evidence);
    assert.equal(row.orderUrl, null);
  });
}

for (const [label, routes, extra, status, officialUrl, httpStatus, outcomes] of [
  ["Reader alone returns a challenge", { [sourceUrl]: noCards, [readerUrlForSource]: challenge },
    {}, "error", sourceUrl, 200, ["parse_error", "blocked"]],
  ["catalog transport fails before a Reader challenge", { [sourceUrl]: { error: "fixture transport failure" }, [readerUrlForSource]: challenge },
    {}, "error", sourceUrl, null, ["error", "blocked"]],
  ["only discovery returns a challenge", { [sourceUrl]: noCards, [sitemapUrl]: challenge, [readerUrlForSource]: { status: 503 } },
    { discoveryUrls: [sitemapUrl] }, "error", sourceUrl, 200, ["parse_error", "blocked", "http_error"]],
  ["official catalog challenge precedes other responses", { [sourceUrl]: { status: 403, ...challenge },
    [fallbackUrl]: noCards, [readerUrlForSource]: { status: 503 } },
    { fallbackUrls: [fallbackUrl] }, "blocked", sourceUrl, 403, ["blocked", "parse_error", "http_error"]],
  ["last completed catalog response supplies the error", { [sourceUrl]: noCards,
    [fallbackUrl]: { status: 502 }, [readerUrlForSource]: { status: 503 } },
    { fallbackUrls: [fallbackUrl] }, "error", fallbackUrl, 502, ["parse_error", "http_error", "http_error"]]
]) {
  test(`AaITR terminal failure: ${label}`, () => {
    const { products: [row], calls } = runMonitor(routes, { ...readerEnabled, ...extra }, { validate: true });
    assert.deepEqual(calls.map((call) => call.url), Object.keys(routes));
    assert.deepEqual(row.raw.attempts.map((attempt) => attempt.outcome), outcomes);
    assert.equal(row.status, status);
    assert.equal(row.evidenceLevel.value, status);
    assert.equal(row.riskTags.some((tag) => tag.value === "direct-blocked"), status === "blocked");
    assert.deepEqual([row.finalUrl, row.httpStatus], [officialUrl, httpStatus]);
    if (httpStatus != null) {
      const observed = row.raw.attempts.find((attempt) => attempt.finalUrl === officialUrl && attempt.httpStatus === httpStatus);
      assert.equal(row.fetchedAt, observed.fetchedAt);
    }
  });
}

test("completed but unparseable browser DOM remains a catalog observation", () => {
  const body = "<main>Fixture catalog had no cards</main>";
  const { products: [row], calls } = runMonitor({
    [sourceUrl]: { status: 503, body: "Offline fixture" }
  }, { browserProbe: { enabled: true } }, { renderer: { body }, validate: true });
  assert.deepEqual(calls.map(({ url }) => url), [sourceUrl]);
  const [direct, browser] = row.raw.attempts;
  assert.equal(direct.outcome, "http_error");
  assert.equal(direct.httpStatus, 503);
  assert.equal(browser.outcome, "parse_error");
  assert.match(browser.note, /product blocks not found/);
  assert.equal(browser.ok, true);
  assert.equal(browser.bytes, body.length);
  assert.equal(browser.httpStatus, null);
  assert.equal(typeof browser.fetchedAt, "string");
  assert.equal(row.fetchedAt, browser.fetchedAt);
  assert.equal(row.httpStatus, null);
  assert.equal(row.status, "error");
  assert.equal(row.evidenceLevel.value, "error");
  assert.equal(row.orderUrl, null);
});

test("browser execution error retains transport diagnostics, not a DOM observation", () => {
  const { products: [row] } = runMonitor({
    [sourceUrl]: { status: 503, body: "Offline fixture" }
  }, { browserProbe: { enabled: true } }, {
    renderer: { error: "Fixture renderer unavailable" }, validate: true
  });
  const [direct, browser] = row.raw.attempts;
  assert.equal(browser.outcome, "error");
  assert.equal(browser.ok, false);
  assert.equal(browser.bytes, 0);
  assert.equal(browser.fetchedAt, undefined);
  assert.equal(row.fetchedAt, direct.fetchedAt);
  assert.equal(row.httpStatus, 503);
  assert.equal(row.status, "error");
});

test("an official block still governs after a later unparseable browser DOM", () => {
  const { products: [row] } = runMonitor({
    [sourceUrl]: { status: 403, body: "Cloudflare Ray ID" }
  }, { browserProbe: { enabled: true } }, {
    renderer: { body: "<main>Fixture catalog had no cards</main>" }, validate: true
  });
  const [direct, browser] = row.raw.attempts;
  assert.equal(browser.outcome, "parse_error");
  assert.equal(row.fetchedAt, direct.fetchedAt);
  assert.equal(row.httpStatus, 403);
  assert.equal(row.status, "blocked");
  assert.equal(row.evidenceLevel.value, "blocked");
  assert.equal(row.orderUrl, null);
});

for (const [label, official, discovery, directBlocked] of [
  ["discovery alone was blocked", noCards, challenge, false],
  ["the official catalog was blocked", { status: 403, ...challenge }, { body: "No links" }, true]
]) {
  test(`successful Reader product: ${label}`, () => {
    const { products: [row] } = runMonitor({
      [sourceUrl]: official, [sitemapUrl]: discovery,
      [readerUrlForSource]: { body: "Markdown Content:\nOffline plan Plenty in Stock" }
    }, { ...readerEnabled, discoveryUrls: [sitemapUrl] }, { validate: true });
    assert.equal(row.raw.strategy, "reader_snapshot");
    assert.equal(row.evidenceLevel.value, "snapshot");
    assert.equal(row.riskTags.some((tag) => tag.value === "direct-blocked"), directBlocked);
    assert.equal(row.raw.attempts.find((attempt) => attempt.outcome === "blocked").strategy,
      directBlocked ? "direct_http" : "discovery");
  });
}

test("other provider adapters keep automatic redirects", () => {
  const finalUrl = "https://other-provider.com/catalog";
  const { products, calls } = runMonitor({
    [sourceUrl]: { status: 302, location: finalUrl },
    [finalUrl]: { body: productHtml }
  }, { adapter: "whmcs_group", provider: "Offline provider" });
  assert.equal(calls[0].redirect, "follow");
  assert.equal(products[0].status, "available");
  assert.equal(products[0].finalUrl, finalUrl);
});


const englishFeatures = {
  CPU: "1vCPU (Opt)", RAM: "512MB (Opt)", Disk: "8GB SSD (Fixed)",
  Bandwidth: "100Mbps Peak (Opt)", Traffic: "1000GB (In+Out) (Fixed)",
  "Port Forwarding": "Free (10 Ports)", Location: "USA, CA (Residential)"
};
const chineseFeatures = {
  CPU: "2vCPU", 内存: "1GB", 硬盘: "16GB SSD", 带宽: "50Mbps",
  流量: "500GB", 转发: "10 ports", 位置: "日本 东京"
};
for (const strategy of ["official", "reader"]) {
  for (const [locale, features, expected] of [
    ["English", englishFeatures, ["1vCPU (Opt) / 512MB (Opt) / 8GB SSD (Fixed)", "100Mbps Peak (Opt) / 1000GB (In+Out) (Fixed) / Free (10 Ports)", "USA, CA (Residential)"]],
    ["Chinese", chineseFeatures, ["2vCPU / 1GB / 16GB SSD", "50Mbps / 500GB / 10 ports", "日本 东京"]],
    ["mixed keys prefer existing Chinese values", { ...englishFeatures, ...chineseFeatures }, ["2vCPU / 1GB / 16GB SSD", "50Mbps / 500GB / 10 ports", "日本 东京"]],
    ["missing fields preserve hints", { CPU: "1vCPU" }, ["1vCPU", "", "fallback region"]]
  ]) {
    test(`AaITR ${strategy} normalizes ${locale}`, () => {
      const lines = Object.entries(features).map(([key, value]) => `${key}: ${value}`);
      const readerUrl = `https://r.jina.ai/${sourceUrl}`;
      const routes = strategy === "official" ? {
        [sourceUrl]: { body: `<div id="products"><div class="card"><h4>Offline VPS</h4><p>Plenty in Stock</p>${lines.map((line) => `<p>${line}</p>`).join("")}<a href="/cart.php?a=add&pid=1">Order Now</a></div></div>` }
      } : {
        [sourceUrl]: { body: "No product cards" },
        [readerUrl]: { body: `Markdown Content:\nOffline VPS Plenty in Stock\n${lines.join("\n")}` }
      };
      const { products, calls } = runMonitor(routes, {
        regionHint: "fallback region",
        readerSnapshot: { enabled: strategy === "reader", urls: [sourceUrl] }
      });
      assert.equal(products.length, 1);
      const record = products[0];
      assert.deepEqual([record.hardware, record.bandwidth, record.region], expected);
      assert.deepEqual(record.raw.features, features);
      assert.equal(record.status, "available");
      assert.equal(record.stockCount, null);
      assert.equal(record.raw.strategy, strategy === "reader" ? "reader_snapshot" : "direct_http");
      assert.deepEqual(calls.map((call) => call.url), strategy === "reader" ? [sourceUrl, readerUrl] : [sourceUrl]);
      if (strategy === "reader") {
        assert.match(record.note, /第三方 Reader 快照/);
        assert.match(record.statusLabel, /^快照:/);
      }
    });
  }
}

test("numeric WHMCS product IDs do not turn an official order link into blocked evidence", () => {
  const pids = ["403", "429", "14032", "14297", "123"];
  const body = '<div id="products">' + pids.map((pid) =>
    `<div class="card"><h4>Fixture plan</h4><a href="/cart.php?a=add&pid=${pid}">Order</a></div>`
  ).join("") + "</div>";
  const { products, calls } = runMonitor({ [sourceUrl]: { body } }, { adapter: "whmcs_group" }, { validate: true });
  assert.deepEqual(calls.map(({ url }) => url), [sourceUrl]);
  assert.deepEqual(products.map(({ raw }) => raw.pid).sort(), [...pids].sort());
  for (const row of products) {
    assert.equal(row.evidenceLevel.value, "official-order", row.raw.pid);
    // A legacy snapshot without a stored badge uses the browser's fallback.
    assert.equal(normalizeProduct({ ...row, evidenceLevel: undefined }, 0)._evidenceBadge.value, "official-order", row.raw.pid);
  }
});

test("official product descriptions of snapshot backups do not change the inventory source", () => {
  const catalogUrl = "https://fixture.invalid/catalog";
  const body = `<div id="products">
    <div class="card"><h4>Backup plan</h4><p>Weekly disk snapshots included.</p>
      <a href="/cart.php?a=add&amp;pid=7">Order</a></div>
    <div class="card"><h4>Storage plan</h4><p>可使用第三方工具创建磁盘快照。</p></div>
  </div>`;
  const { products, calls } = runMonitor({ [catalogUrl]: { body } },
    { adapter: "whmcs_group", provider: "Synthetic", url: catalogUrl }, { validate: true });
  assert.deepEqual(calls.map(({ url }) => url), [catalogUrl]);
  assert.deepEqual(products.map((row) => [row.name, row.status, row.evidenceLevel.value]), [
    ["Backup plan", "available", "official-order"], ["Storage plan", "unknown", "unverified"]
  ]);
  for (const row of products) {
    assert.ok(!row.riskTags.some(({ value }) => value === "third-party-snapshot"), row.name);
    assert.equal(normalizeProduct({ ...row, evidenceLevel: undefined }, 0)._evidenceBadge.value,
      row.evidenceLevel.value, row.name);
  }
});


test("catalog features are not fetch errors in generated or fallback evidence", () => {
  const url = "https://fixture.invalid/catalog";
  const body = `<div id="products">
    <div class="card"><h4>Compute plan</h4><p>Error-correcting memory included.</p>
      <a href="/cart.php?a=add&amp;pid=7">Order</a></div>
    <div class="card"><h4>Storage plan</h4><p>Configurable idle timeout.</p></div>
  </div>`;
  const { products, calls } = runMonitor({ [url]: { body } },
    { adapter: "whmcs_group", provider: "Synthetic", url }, { validate: true });
  assert.deepEqual(calls.map((call) => call.url), [url]);
  assert.deepEqual(products.map((row) => [
    row.name, row.status, row.evidenceLevel.value,
    normalizeProduct({ ...row, evidenceLevel: undefined }, 0)._evidenceBadge.value
  ]), [
    ["Compute plan", "available", "official-order", "official-order"],
    ["Storage plan", "unknown", "unverified", "unverified"]
  ]);

  for (const row of [{ status: "error", evidence: "HTTP 503" },
    { status: "unknown", evidence: "fetch failed: timeout" }]) {
    assert.equal(normalizeProduct(row, 0)._evidenceBadge.value, "error");
  }
});

test("network features must not be counted as a blocked catalog fetch", () => {
  const url = "https://fixture.invalid/catalog";
  const body = '<div id="products">' +
    '<div class="card"><h4>Mail plan</h4><p>Outbound SMTP is blocked.</p><a href="/cart.php?a=add&amp;pid=7">Order</a></div>' +
    '<div class="card"><h4>Catalog plan</h4><p>Outbound SMTP is blocked.</p></div>' +
    '<div class="card"><h4>DNS plan</h4><p>Cloudflare DNS included.</p><a href="/cart.php?a=add&amp;pid=8">Order</a></div>' +
    '</div>';
  const { products, calls } = runMonitor({ [url]: { body } },
    { adapter: "whmcs_group", provider: "Synthetic", url }, { validate: true });
  assert.deepEqual(calls.map(({ url }) => url), [url]);
  const byName = new Map(products.map((row) => [row.name, row]));
  for (const [name, status, badge] of [
    ["Mail plan", "available", "official-order"], ["Catalog plan", "unknown", "unverified"],
    ["DNS plan", "available", "official-order"]
  ]) {
    const row = byName.get(name);
    assert.equal(row.status, status, name);
    assert.equal(row.evidenceLevel.value, badge, name);
    assert.equal(row.riskTags.some(({ value }) => value === "direct-blocked"), false, name);
    assert.equal(normalizeProduct({ ...row, evidenceLevel: undefined }, 0)._evidenceBadge.value, badge, name);
  }
  assert.equal(normalizeProduct({ status: "unknown", raw: { official: { outcome: "blocked" } } }, 0)._evidenceBadge.value, "blocked");
});

test("the fallback still recognizes actual blocking evidence", () => {
  for (const record of [
    { status: "blocked" }, { evidence: "HTTP 403 Forbidden" },
    { evidence: "HTTP/2 429 Too Many Requests" }, { evidence: "official direct fetch blocked" }
  ]) {
    assert.equal(normalizeProduct({ status: "unknown", ...record }, 0)._evidenceBadge.value, "blocked");
  }
});

test("WHMCS structured refund terms distinguish unavailable refunds, site credit, and unconditional refunds", () => {
  const cases = [
    { name: "Trial", policy: "无", restricted: true },
    { name: "Special", policy: "特殊产品，无", restricted: true },
    { name: "Credit", policy: "特殊产品，仅退网站余额", restricted: true },
    { name: "Unconditional", policy: "48小时不满意，无条件", restricted: false },
    { name: "Unspecified", policy: "", restricted: false },
    { name: "Unrelated feature", policy: "", unrelated: "无", restricted: false },
    { name: "Existing prose", policy: "", note: "No refunds", restricted: true }
  ];
  const body = '<div id="products">' + cases.map(({ name, policy, unrelated, note }, index) =>
    `<div class="card"><h4>${name}</h4><p>${note ?? ""}</p><ul>
      ${policy ? `<li>退款 <b>${policy}</b></li>` : ""}
      ${unrelated ? `<li>优惠 <b>${unrelated}</b></li>` : ""}
    </ul><a href="/cart.php?a=add&pid=${index + 1}">Order</a></div>`
  ).join("") + "</div>";
  const { products, calls } = runMonitor({ [sourceUrl]: { body } }, { adapter: "whmcs_group" });
  assert.deepEqual(calls.map((call) => call.url), [sourceUrl]);
  assert.equal(products.length, cases.length);
  for (const { name, policy, restricted } of cases) {
    const product = products.find((entry) => entry.name === name);
    assert.ok(product, name);
    assert.equal(product.raw.features["退款"] ?? "", policy, name);
    assert.deepEqual(product.riskTags.filter((tag) => tag.value === "refund-limited"),
      restricted ? [{ value: "refund-limited", label: "退款限制", severity: "medium" }] : [], name);
  }
});

test("Reader stock comes from the plan heading, not stock language about add-ons", () => {
  const readerUrl = `https://r.jina.ai/${sourceUrl}`;
  const { products } = runMonitor({
    [sourceUrl]: { body: "No product cards" },
    [readerUrl]: { body: [
      "Markdown Content:",
      "Plan A Plenty in Stock",
      "Optional additional IPs are sold out for now.",
      "Plan B Sold Out",
      "Additional IPs are in stock for existing customers."
    ].join("\n") }
  }, { readerSnapshot: { enabled: true, urls: [sourceUrl] } });

  for (const [name, stockLabel, status] of [
    ["Plan A", "Plenty in Stock", "available"],
    ["Plan B", "Sold Out", "unavailable"]
  ]) {
    const record = products.find((entry) => entry.name === name);
    assert.ok(record, name);
    assert.equal(record.raw.stockLabel, stockLabel, name);
    assert.equal(record.statusLabel, `快照: ${stockLabel}`, name);
    assert.equal(record.status, status, name);
    assert.equal(record.stockCount, null, name);
  }
  assert.equal(products.length, 2);
});

test("WHMCS exposes monthly traffic allowances in the public bandwidth field", () => {
  const cases = [
    ["Capped", [["月流量", "3000GB"]], "300Mbps / 月流量 3000GB / 1 IPv4"],
    ["Unlimited", [["月流量", "不限"]], "300Mbps / 月流量 不限 / 1 IPv4"],
    ["Standard", [["流量", "1TB"]], "300Mbps / 1TB / 1 IPv4"],
    ["Missing", [], "300Mbps / 1 IPv4"]
  ];
  const body = '<div id="products">' + cases.map(([name, traffic], index) => {
    const features = [["带宽", "300Mbps"], ...traffic, ["IP", "1 IPv4"]];
    return `<div class="card"><h4>${name}</h4><ul>${features.map(([key, value]) =>
      `<li>${key} <b>${value}</b></li>`).join("")}</ul><a href="/cart.php?a=add&pid=${index + 1}">Order</a></div>`;
  }).join("") + "</div>";
  const { products } = runMonitor({ [sourceUrl]: { body } }, { adapter: "whmcs_group" });
  assert.deepEqual(Object.fromEntries(products.map((p) => [p.name, p.bandwidth])),
    Object.fromEntries(cases.map(([name, , bandwidth]) => [name, bandwidth])));
});

test("WHMCS retains the advertised NAT port allowance in the public network specs", () => {
  const cases = [
    ["Small", "2 TCP/UDP"], ["Medium", "4 TCP/UDP"],
    ["Large", "6 TCP/UDP"], ["XL", "10 TCP/UDP"], ["Unspecified", ""]
  ];
  const cards = cases.map(([name, ports], index) => `<div class="card"><h4>${name}</h4>
    <ul><li>带宽 <b>50Mbps</b></li><li>月流量 <b>300GB</b></li><li>IP <b>共享1 IPv4</b></li>
    ${ports ? `<li>NAT端口 <b>${ports}</b></li>` : ""}</ul>
    <a href="/cart.php?a=add&amp;pid=${index + 1}">Order</a></div>`);
  const { products } = runMonitor({ [sourceUrl]: { body: `<div id="products">${cards.join("")}</div>` } },
    { adapter: "whmcs_group" }, { validate: true });
  const networkByName = Object.fromEntries(products.map((product) => [product.name, product.bandwidth]));
  assert.deepEqual(networkByName, Object.fromEntries(cases.map(([name, ports]) => [
    name, "50Mbps / 月流量 300GB / 共享1 IPv4" + (ports ? ` / NAT端口 ${ports}` : "")
  ])));
});

test("WHMCS resolves checkout links from the final document after a directory redirect", () => {
  const catalogUrl = "https://www.lisahost.com/legacy/catalog";
  const finalUrl = "https://www.lisahost.com/billing/store/";
  const checkout = (href, name) => `<div class="card"><h4>${name}</h4><a href="${href}">Order</a></div>`;
  const body = '<div id="products">' + [
    checkout("cart.php?a=add&amp;pid=41", "Relative"),
    checkout("/cart.php?a=add&amp;pid=42", "Root-relative")
  ].join("") + "</div>";
  const { products, calls } = runMonitor({
    [catalogUrl]: { status: 302, location: finalUrl },
    [finalUrl]: { body }
  }, { url: catalogUrl, adapter: "whmcs_group" });

  assert.deepEqual(calls.map((call) => call.url), [catalogUrl, finalUrl]);
  for (const row of products) {
    assert.equal(row.sourceUrl, catalogUrl);
    assert.equal(row.finalUrl, finalUrl);
    assert.equal(row.status, "available");
  }
  const links = Object.fromEntries(products.map((row) => [row.name, row.orderUrl]));
  assert.deepEqual(links, {
    Relative: "https://www.lisahost.com/billing/store/cart.php?a=add&pid=41",
    "Root-relative": "https://www.lisahost.com/cart.php?a=add&pid=42"
  });
});

test("Reader stock headings carry the matching catalog source, never a checkout link", () => {
  const category = "https://www.aaitr.com/store/other-category";
  const reader = `https://r.jina.ai/${category}`;
  const { products, calls } = runMonitor({
    [sourceUrl]: { body: "No product cards" },
    [reader]: { body: "Markdown Content:\nFirst plan Plenty in Stock\nSecond plan Sold Out" }
  }, { readerSnapshot: { enabled: true, urls: [category] } }, { validate: true });
  assert.deepEqual(calls.map(({ url }) => url), [sourceUrl, reader]);
  assert.deepEqual(products.map(({ status }) => status), ["available", "unavailable"]);
  for (const plan of products) {
    assert.equal(plan.orderUrl, null, plan.name);
    assert.equal(plan.sourceUrl, category, plan.name);
    assert.equal(plan.stockCount, null);
    assert.ok(!plan.riskTags.some(({ value }) => value === "order-only"));
  }
  assert.equal(products[0].evidenceLevel.value, "snapshot");
  assert.ok(products.every((plan) => plan.riskTags.some(({ value }) => value === "third-party-snapshot")));
  const withoutBadge = { ...products[0], evidenceLevel: undefined };
  assert.equal(normalizeProduct(withoutBadge, 0)._evidenceBadge.value, "snapshot");
  assert.equal(normalizeProduct({ ...withoutBadge, raw: undefined }, 0)._evidenceBadge.value, "snapshot");
  assert.ok(products[0].riskTags.some(({ value }) => value === "stock-unstated"));
});

test("ZLIDC support warnings require evidence from the individual product card", () => {
  const catalog = "https://example.invalid/catalog";
  const card = (name, pid, detail = "", button = "Order") => `<div class="product-wrap-box">
    <h3 class="product-wrap-title">${name}</h3><p class="product-wrap-price">$29 USD Monthly</p>
    ${detail ? `<p>${detail}</p>` : ""}
    ${pid ? `<a href="/cart.php?a=add&amp;pid=${pid}">${button}</a>` : ""}
  </div>`;
  const body = "<aside>Contact support for pre-order products</aside>" + [
    card("Standard", 41),
    card("Catalog only", null),
    card("Pre-order plan", 42),
    card("Special", 43, "This plan needs support confirmation."),
    card("Reserved", 44, "", "预售")
  ].join("");
  const { products } = runMonitor({ [catalog]: { body } }, {
    id: "zlidc-offline", url: catalog, adapter: "zlidc_product_wrap", provider: "ZLIDC"
  }, { validate: true });
  const rows = new Map(products.map((row) => [row.name, row]));
  const warnings = Object.fromEntries(products.map((row) => [
    row.name, row.riskTags.some((tag) => tag.value === "manual-confirm")
  ]));
  assert.deepEqual(warnings, {
    Standard: false, "Catalog only": false, "Pre-order plan": true, Special: true, Reserved: true
  });
  assert.equal(rows.get("Special").note, "This plan needs support confirmation.");
  assert.equal(rows.get("Standard").evidenceLevel.value, "official-order");
  assert.equal(rows.get("Standard").stockCount, null);
  assert.ok(rows.get("Standard").riskTags.some((tag) => tag.value === "order-only"));
  assert.equal(rows.get("Catalog only").status, "unknown");
  assert.equal(rows.get("Catalog only").orderUrl, null);
});

for (const adapter of ["whmcs_group", "zlidc_product_wrap"]) {
  test(`${adapter} keeps catalog-card positions separate from real checkout PIDs`, () => {
    const catalog = "https://example.invalid/billing/catalog";
    const cards = [
      ["Catalog only", ""],
      ["Real PID 1", '<a href="cart.php?a=add&amp;pid=1">Order</a>'],
      ["Generic cart", '<a href="cart.php?a=add">Order</a>'],
      ["Real PID 42", '<a href="cart.php?a=add&amp;pid=">Choose</a><a href="cart.php?pid=42&amp;a=add">Order</a>']
    ].map(([name, links]) => adapter === "whmcs_group"
      ? `<div class="card"><h4>${name}</h4>${links}</div>`
      : `<div class="product-wrap-box"><h3 class="product-wrap-title">${name}</h3>${links}</div>`);
    const body = `<div id="products">${cards.join("")}</div>`;
    const { products } = runMonitor({ [catalog]: { body } }, { id: "fixture", url: catalog, adapter }, { validate: true });
    const rows = Object.fromEntries(products.map((row) => [row.name, [row.id, row.raw.pid, row.status, row.orderUrl]]));
    assert.deepEqual(rows, {
      "Catalog only": ["fixture-idx-1", null, "unknown", null],
      "Real PID 1": ["fixture-pid-1", "1", "available", "https://example.invalid/billing/cart.php?a=add&pid=1"],
      "Generic cart": ["fixture-idx-3", null, "unknown", null],
      "Real PID 42": ["fixture-pid-42", "42", "available", "https://example.invalid/billing/cart.php?pid=42&a=add"]
    });
  });
}

for (const adapter of ["whmcs_group", "zlidc_product_wrap"]) {
  test(`${adapter} does not treat a disabled checkout as order evidence`, () => {
    const catalog = "https://example.invalid/billing/catalog";
    const link = (pid, attr = "") => `<a href="cart.php?a=add&amp;pid=${pid}" ${attr}>Order</a>`;
    const cards = [
      ["ARIA disabled", link(10, 'aria-disabled="true"')],
      ["CSS disabled", link(11, 'class="btn disabled"')],
      ["Disabled attribute", link(12, "disabled")],
      ["Enabled alternative", link(13, 'aria-disabled="true"') + link(14, 'aria-disabled="false"')]
    ].map(([name, links]) => adapter === "whmcs_group"
      ? `<div class="card"><h4>${name}</h4>${links}</div>`
      : `<div class="product-wrap-box"><h3 class="product-wrap-title">${name}</h3>${links}</div>`);
    const { products } = runMonitor({ [catalog]: { body: `<div id="products">${cards.join("")}</div>` } }, {
      id: "fixture", url: catalog, adapter
    }, { validate: true });
    const rows = Object.fromEntries(products.map((row) => [row.name, [
      row.id, row.raw.pid, row.status, row.orderUrl, row.evidenceLevel.value
    ]]));
    assert.deepEqual(rows, {
      "ARIA disabled": ["fixture-pid-10", "10", "unknown", null, "unverified"],
      "CSS disabled": ["fixture-pid-11", "11", "unknown", null, "unverified"],
      "Disabled attribute": ["fixture-pid-12", "12", "unknown", null, "unverified"],
      "Enabled alternative": ["fixture-pid-14", "14", "available", "https://example.invalid/billing/cart.php?a=add&pid=14", "official-order"]
    });
  });
}

for (const [adapter, expectedError] of [
  ["lagom_product_list", /Lagom product cards not found/],
  ["whmcs_group", /WHMCS product cards not found/],
  ["zlidc_product_wrap", /ZLIDC product-wrap cards not found/],
  ["vircs_inertia_product", /VIRCS Inertia JSON script not found/]
]) {
  test(`${adapter} parse failure retains the completed HTTP response`, () => {
    const url = "https://catalog.example/plans";
    const finalUrl = "https://catalog.example/plans/en";
    const { products: [row] } = runMonitor({
      [url]: { status: 302, location: finalUrl },
      [finalUrl]: { status: 203, body: "<main>Catalog layout changed</main>" }
    }, { url, adapter }, { validate: true });
    assert.equal(row.status, "error");
    assert.match(row.error, expectedError);
    assert.equal(row.stockCount, null);
    assert.equal(row.sourceUrl, url);
    assert.equal(row.httpStatus, 203);
    assert.equal(row.finalUrl, finalUrl);
  });
}

test("a transport failure does not invent a completed HTTP response", () => {
  const url = "https://catalog.example/plans";
  const { products: [row] } = runMonitor({
    [url]: { error: "Offline transport failure" }
  }, { url, adapter: "lagom_product_list" }, { validate: true });
  assert.equal(row.status, "error");
  assert.equal(row.error, "Offline transport failure");
  assert.equal(row.httpStatus, null);
  assert.equal(row.finalUrl, url);
});

test("explicit identity waivers do not produce a required-identity warning", () => {
  const url = "https://fixture.invalid/catalog";
  const cases = [
    ["Plan A", "无需实名认证。", false],
    ["Plan B", "No KYC required.", false],
    ["Plan C", "KYC is not required", false],
    ["Plan D", "KYC-free", false],
    ["Plan E", "免实名", false],
    ["Plan F", "需要实名认证", true],
    ["Plan G", "KYC required", true],
    ["Plan H", "无需实名认证；升级时需要实名认证", true],
    ["Plan I", "No KYC required unless a review is requested", true],
    ["Plan J", "No KYC exemption is available", true],
    ["Plan K", "KYC may be required for some orders", true],
    ["KYC required for upgrades", "No KYC required.", true],
    ["Plan L", "Standard networking", false],
    ["Plan M", "No KYC required?", true],
    ["Plan N", "No KYC required. Except on flagged orders.", true]
  ];
  const body = '<div id="products">' + cases.map(([name, note], i) =>
    `<div class="card"><h4>${name}</h4><p>${note}</p><a href="/cart.php?a=add&amp;pid=${i + 1}">Order</a></div>`
  ).join("") + "</div>";
  const { products, calls } = runMonitor({ [url]: { body } },
    { adapter: "whmcs_group", provider: "Synthetic", url }, { validate: true });
  assert.deepEqual(calls.map(({ url }) => url), [url]);
  const byName = new Map(products.map((row) => [row.name, row]));
  assert.equal(byName.size, cases.length);
  const signals = cases.map(([name, note]) => {
    const row = byName.get(name);
    assert.equal(row.note, note);
    assert.equal(row.status, "available");
    return [name, row.riskTags.find((tag) => tag.value === "identity-required")?.severity ?? null];
  });
  assert.deepEqual(signals, cases.map(([name, , expected]) => [name, expected ? "high" : null]));
});

test("Reader rows from different WHMCS catalog groups retain distinct stable IDs", () => {
  const groups = ["2", "13"].map((gid) => `https://www.aaitr.com/cart.php?gid=${gid}`);
  const namedStore = `${sourceUrl}?language=english`;
  const pages = [...groups, namedStore];
  const routes = {
    [sourceUrl]: { body: "No product cards" },
    ...Object.fromEntries(pages.map((page) => [
      `https://r.jina.ai/${page}`, { body: "Markdown Content:\nBasic In Stock\nPlus Sold Out" }
    ]))
  };
  const readIds = (urls) => {
    const { products, calls } = runMonitor(routes, {
      readerSnapshot: { enabled: true, urls }
    }, { validate: true });
    assert.deepEqual(calls.map(({ url }) => url), [sourceUrl, ...urls.map((url) => `https://r.jina.ai/${url}`)]);
    assert.equal(products.length, 6);
    assert.equal(new Set(products.map(({ id }) => id)).size, 6);
    return new Map(products.map(({ id, sourceUrl: page, name }) => [`${page}#${name}`, id]));
  };
  const ids = readIds(pages);
  assert.deepEqual(ids, readIds([...pages].reverse()));
  assert.equal(ids.get(`${namedStore}#Basic`), "offline-aaitr-reader-store-srv-1");
  assert.equal(ids.get(`${namedStore}#Plus`), "offline-aaitr-reader-store-srv-2");
});

for (const strategy of ["direct", "reader"]) {
  test(`AaITR ${strategy} keeps negated stock labels unavailable`, () => {
    const cases = [
      ["Basic", "Not in Stock", "unavailable"],
      ["Standard", "NOT CURRENTLY IN STOCK", "unavailable"],
      ["Large", "No Longer in Stock", "unavailable"],
      ["Mini", "Currently Not in Stock", "unavailable"],
      ["Small", "In Stock", "available"],
      ["Starter", "Plenty in Stock", "available"]
    ];
    const readerUrl = `https://r.jina.ai/${sourceUrl}`;
    const routes = strategy === "reader" ? {
      [sourceUrl]: { body: "No product cards" },
      [readerUrl]: { body: ["Markdown Content:", ...cases.map(([name, label]) => `${name} ${label}`)].join("\n") }
    } : {
      [sourceUrl]: { body: '<div id="products">' + cases.map(([name, label], i) =>
        `<div class="card"><h4>${name} ${name === "Mini" ? label.replaceAll(" ", "  ") : label}</h4><a href="/cart.php?a=add&pid=${i + 1}">Order Now</a></div>`
      ).join("") + "</div>" }
    };
    const { products } = runMonitor(routes, {
      readerSnapshot: { enabled: strategy === "reader", urls: [sourceUrl] }
    }, { validate: true });
    const observed = products.map(({ name, raw, status, evidenceLevel }) => [name, raw.stockLabel, status, evidenceLevel.value]);
    const expected = cases.map(([name, label, status]) => [
      name, label, status, status === "unavailable" ? "unavailable" : strategy === "reader" ? "snapshot" : "official-order"
    ]);
    assert.deepEqual(observed.sort(), expected.sort());
  });
}

test("AaITR official cards require real plan checkout or explicitly stated plan stock", () => {
  const link = (query, disabled = false) =>
    `<a href="/cart.php?${query.replaceAll("&", "&amp;")}"${disabled ? ' aria-disabled="true"' : ""}>Order Now</a>`;
  const fixtures = [
    ["TextCTA", "", "<span>立即购买</span>", "unknown", null, "unverified"],
    ["Annual", "", "<p>renew with Order Now</p>", "unknown", null, "unverified"],
    ["Disabled", "", link("a=add&pid=3", true), "unknown", null, "unverified"],
    ["Alternative", "", link("a=add&pid=4", true) + link("a=add&pid=5"), "available", "a=add&pid=5", "official-order"],
    ["Real", "", link("pid=6&a=add"), "available", "pid=6&a=add", "official-order"],
    ["Explicit", "In Stock", "", "available", null, "official-stock"],
    ["Sold", "Sold Out", link("a=add&pid=8"), "unavailable", "a=add&pid=8", "unavailable"],
    ["Ordinary", "", "", "unknown", null, "unverified"],
    ["Enabled", "", link("a=add&pid=9"), "available", "a=add&pid=9", "official-order"],
    ["Addons", "", "<p>Extra volumes In Stock</p>", "unknown", null, "unverified"],
    ["Standalone", "", "<p>In Stock</p>", "available", null, "official-stock"]
  ];
  const html = '<div id="products">' + fixtures.map(([name, label, content]) =>
    `<div class="card"><h4>${name} ${label}</h4><p>10元</p>${content}</div>`).join("") + "</div>";
  const observedUrl = new URL("/store/observed", sourceUrl).href;
  const { products, calls } = runMonitor({ [sourceUrl]: { status: 302, location: observedUrl },
    [observedUrl]: { body: html } }, {}, { validate: true });
  assert.deepEqual(calls.map(({ url }) => url), [sourceUrl, observedUrl]);
  assert.equal(products.length, fixtures.length);
  for (const [name, , , status, query, level] of fixtures) {
    const row = products.find((p) => p.name === name);
    assert.ok(row, name);
    assert.equal(row.status, status, name);
    assert.equal(row.sourceUrl, observedUrl, name);
    assert.equal(row.orderUrl, query ? new URL("/cart.php?" + query, sourceUrl).href : null, name);
    assert.equal(row.evidenceLevel.value, level, name);
    assert.equal(normalizeProduct(row, 0)._evidenceBadge.value, level, name);
    assert.equal(normalizeProduct({ ...row, evidenceLevel: null }, 0)._evidenceBadge.value, level, name);
    assert.equal(row.stockCount, null, name);
    if (!row.orderUrl) assert.equal(row.riskTags.some(t => t.value === "order-only"), false, name);
  }
  assert.equal(products.find((row) => row.name === "Disabled").raw.pid, "3");
});

for (const strategy of ["direct", "reader"]) {
  test(`AaITR ${strategy} only uses plan quotes, not fee or add-on amounts`, () => {
    const cases = [
      ["FeeOnly", ["退款手续费：5元"], null, null],
      ["AddOnFirst", ["附加 IPv4：10元", "价格：88元/月"], "88元/月", 88],
      ["AddOnLast", ["价格：88元/月", "附加 IPv4：10元"], "88元/月", 88],
      ["Plain", ["10元"], "10元", 10],
      ["English", ["Price: ¥1,800.50 CNY/yearly"], "¥1,800.50 CNY/yearly", 1800.5],
      ["Free", ["價格：0元"], "0元", 0],
      ["Starting", ["Starting from ¥8 CNY"], "Starting from ¥8 CNY", 8],
      ["Ambiguous", ["价格：10元", "价格：20元"], null, null],
      ["AmbiguousStandalone", ["10元", "20元"], null, null],
      ["NoPrice", ["CPU: 1vCPU"], null, null],
      ["StandaloneAndExplicit", ["5元", "价格：88元/月"], "88元/月", 88],
      ["Discount", ["折扣：减30元"], null, null]
    ];
    const readerUrl = `https://r.jina.ai/${sourceUrl}`;
    const routes = strategy === "direct"
      ? { [sourceUrl]: { body: '<div id="products">' + cases.map(([name, lines]) =>
        "<div class=\"card\"><h4>" + name + " In Stock</h4>" +
        lines.map((line) => "<p>" + line + "</p>").join("") + "</div>").join("") + "</div>" } }
      : { [sourceUrl]: { body: "No product cards" },
        [readerUrl]: { body: ["Markdown Content:", ...cases.flatMap(([name, lines]) =>
          [name + " In Stock", ...lines])].join("\n") } };
    const { products, calls } = runMonitor(routes, {
      readerSnapshot: { enabled: strategy === "reader", urls: [sourceUrl] }
    }, { validate: true });
    assert.deepEqual(calls.map(({ url }) => url), strategy === "direct" ? [sourceUrl] : [sourceUrl, readerUrl]);
    assert.equal(products.length, cases.length);
    for (const [name, , price, value] of cases) {
      const row = products.find((product) => product.name === name);
      assert.ok(row, name);
      assert.deepEqual([row.price, row.priceValue], [price, value], name);
      assert.deepEqual([row.status, row.stockCount, row.orderUrl], ["available", null, null], name);
      assert.equal(row.evidenceLevel.value, strategy === "direct" ? "official-stock" : "snapshot", name);
      assert.equal(row.riskTags.some(({ value }) => value === "price-missing"), price === null, name);
    }
  });
}

test("official AaITR plan stock is independent of explicitly scoped add-on stock", () => {
  const cases = [
    ["Heading", "In Stock", ["Optional additional IPs are sold out for now."], false, "available", "In Stock", "official-stock"],
    ["Standalone", "", ["Additional IPv4 addresses are out of stock.","Plenty in Stock"], false, "available", "Plenty in Stock", "official-stock"],
    ["Checkout", "", ["Extra volumes Sold Out"], true, "available", "", "official-order"],
    ["NoEvidence", "", ["Optional backups are not in stock."], false, "unknown", "", "unverified"],
    ["Chinese", "库存充足", ["附加 IPv4：缺货"], false, "available", "库存充足", "official-stock"],
    ["Negative", "Sold Out", ["Extra ports are in stock."], true, "unavailable", "Sold Out", "unavailable"],
    ["FreeText", "", ["This plan is out of stock."], true, "unavailable", "out of stock", "unavailable"],
    ["Mixed", "", ["Optional backups are sold out; this plan is also sold out."], true, "unavailable", "sold out", "unavailable"],
    ["Extra volumes", "Sold Out", [], true, "unavailable", "Sold Out", "unavailable"],
    ["PositiveFirst", "", ["Optional backups are in stock.","Plenty in Stock"], false, "available", "Plenty in Stock", "official-stock"]
  ];
  const body = '<div id="products">' + cases.map(([name, heading, lines, checkout], index) =>
    '<div class="card"><h4>' + name + (heading ? " " + heading : "") + '</h4><p>10元</p>' +
    lines.map((line) => "<p>" + line + "</p>").join("") +
    (checkout ? '<a href="/cart.php?a=add&amp;pid=' + (index + 1) + '">Order Now</a>' : "") + "</div>"
  ).join("") + "</div>";
  const { products } = runMonitor({ [sourceUrl]: { body } }, {}, { validate: true });
  assert.equal(products.length, cases.length);
  for (const [name, , , checkout, status, label, level] of cases) {
    const row = products.find((product) => product.name === name);
    assert.ok(row, name);
    assert.deepEqual([row.status, row.raw.stockLabel, row.evidenceLevel.value, Boolean(row.orderUrl), row.stockCount],
      [status, label, level, checkout, null], name);
  }
});

test("Reader add-on facts do not start products or steal plan specifications", () => {
  const report = [
    "Markdown Content:", "Plan A Sold Out", "Optional backups are In Stock",
    "CPU: 2 vCPU", "附加 IPv4： 缺货", "Price: 88元/月",
    "Extra volumes Sold Out", "CPU: 1 vCPU"
  ].join("\n");
  const { products } = runMonitor({
    [sourceUrl]: { status: 503 }, [readerUrlForSource]: { body: report }
  }, readerEnabled, { validate: true });
  assert.equal(products.length, 2);
  assert.deepEqual(products.map(({ name, status, hardware, price }) => [name, status, hardware, price])
    .sort(([a], [b]) => a.localeCompare(b)), [
    ["Extra volumes", "unavailable", "1 vCPU", null],
    ["Plan A", "unavailable", "2 vCPU", "88元/月"]
  ]);
});
