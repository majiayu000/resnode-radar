import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "node-html-parser";

test("each sortable inventory column is also available in the sort menu", () => {
  const page = parse(readFileSync(new URL("../index.html", import.meta.url), "utf8"));
  const columns = page.querySelectorAll("[data-sort-col]");
  const menu = page.querySelector("[data-sort]");
  assert.ok(columns.length && menu);
  for (const header of columns) {
    const value = header.getAttribute("data-sort-col");
    const option = menu.querySelector(`option[value="${value}"]`);
    assert.ok(option?.textContent.trim(), `No labeled menu option for column: ${value}`);
  }
});
