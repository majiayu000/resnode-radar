import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "node-html-parser";

const page = parse(readFileSync(new URL("../index.html", import.meta.url), "utf8"));
const section = page.querySelector("#tools");

test("both diagnostic cards provide a source link with JavaScript disabled", () => {
  for (const [name, repo] of [["测 IP 质量", "IPQuality"], ["测线路", "NetQuality"]]) {
    const card = section.querySelectorAll("article").find((row) => row.querySelector("h3")?.textContent === name);
    const link = card?.querySelector(`a[href="https://github.com/xykt/${repo}"]`);
    assert.ok(link?.textContent.includes(repo), name);
  }
});

test("diagnostic cards do not offer download-and-run shell shortcuts", () => {
  assert.equal(section.querySelector("[data-copy]") !== null, false, "remove executable copy buttons");
  assert.doesNotMatch(section.textContent, /\b(?:bash|sh)\s+<\(|\|\s*(?:bash|sh)\b/);
});
