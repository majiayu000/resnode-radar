import assert from "node:assert/strict";
import { test } from "node:test";
import {
  matchSnapshotHeading, statusFromSnapshotStock, stockLabelFromText, stripStockLabels,
} from "./aaitr-snapshot-stock.mjs";

for (const [label, expected] of [
  ["没有货", "unavailable"], ["沒有貨", "unavailable"],
  ["无货", "unavailable"], ["無貨", "unavailable"],
  ["缺货", "unavailable"], ["缺貨", "unavailable"],
  ["Not yet in stock", "unavailable"], ["Not yet back in stock", "unavailable"],
  ["Not in stock yet", "unavailable"], ["Not back in stock", "unavailable"],
  ["有货", "available"], ["有貨", "available"], ["In Stock", "available"],
]) {
  test(`AaITR preserves the plan name and full stock label: ${label}`, () => {
    const title = `Starter ${label}`;
    assert.equal(stockLabelFromText(title), label);
    assert.equal(statusFromSnapshotStock(label), expected);
    assert.equal(stripStockLabels(title).trim(), "Starter");
    const heading = matchSnapshotHeading(title);
    assert.deepEqual(heading?.slice(1), ["Starter", label]);
    // A second positive indicator must not win over explicit unavailability.
    if (expected === "unavailable") assert.equal(stockLabelFromText(`In Stock / ${title}`), label);
  });
}
