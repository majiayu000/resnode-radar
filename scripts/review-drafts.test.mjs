import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "node-html-parser";

// These published templates have no first-hand measurement evidence yet.
// Check the article that a visitor sees even when crawlers respect noindex.
for (const provider of ["aaitr", "lisahost"]) {
  const html = readFileSync(new URL(`../reviews/${provider}.html`, import.meta.url), "utf8");
  const page = parse(html);
  const article = page.querySelector("main article");

  test(`${provider}: draft metric fields cannot be mistaken for observations`, () => {
    const fields = article.querySelectorAll(".score-strip > div, [data-review-results] > div");
    const entries = fields.map((field) => [
      field.querySelector("dt, span")?.textContent.trim(),
      field.querySelector("dd, strong")?.textContent.trim()
    ]);
    assert.deepEqual(entries, [
      ["综合评分", "未评分"], ["样本延迟", "未测量"], ["实付价格", "未记录"]
    ]);
  });

  test(`${provider}: unfinished review identifies its evidence gap before giving any verdict`, () => {
    assert.match(article.querySelector("h1").textContent, /草稿/);
    assert.match(article.textContent, /尚无可复核的实测样本/);
    assert.doesNotMatch(article.textContent, /推荐候选|适合谁/);
    assert.match(page.querySelector('meta[name="robots"]').getAttribute("content"), /\bnoindex\b/);
    assert.ok(article.querySelectorAll("ul li").length > 0, "keep the plan for collecting evidence");
  });
}
