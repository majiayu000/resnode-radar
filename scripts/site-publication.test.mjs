import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "node-html-parser";

const root = new URL("../", import.meta.url);
const site = new URL("https://majiayu000.github.io/resnode-radar/");
const page = parse(readFileSync(new URL("index.html", root), "utf8"));
const head = page.querySelector("head");
const meta = (key, value) => head.querySelector(`meta[${key}="${value}"]`)?.getAttribute("content");

test("the sitemap and sharing metadata identify the published project homepage", () => {
  assert.equal(head.querySelector('link[rel="canonical"]')?.getAttribute("href"), site.href);
  assert.equal(meta("property", "og:url"), site.href);
  const sitemap = parse(readFileSync(new URL("sitemap.xml", root), "utf8"));
  assert.ok(sitemap.querySelectorAll("urlset > url > loc").some(loc => loc.textContent.trim() === site.href));
});

test("the refresh FAQ points to the monitor run history for actual execution", () => {
  const explanation = page.querySelector("#faq-refresh").nextElementSibling;
  const history = "https://github.com/majiayu000/resnode-radar/actions/workflows/monitor.yml";
  assert.ok(explanation?.querySelector(`a[href="${history}"]`));
});

test("the social cards reference a shipped PNG with the advertised dimensions", () => {
  const image = new URL(meta("property", "og:image"));
  assert.equal(meta("name", "twitter:image"), image.href);
  assert.equal(image.origin, site.origin);
  assert.ok(image.pathname.startsWith(site.pathname + "assets/"), "image must be a published project asset");
  const png = readFileSync(new URL(image.pathname.slice(site.pathname.length), root));
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png.toString("ascii", 12, 16), "IHDR");
  assert.equal(meta("property", "og:image:width"), String(png.readUInt32BE(16)));
  assert.equal(meta("property", "og:image:height"), String(png.readUInt32BE(20)));
});
