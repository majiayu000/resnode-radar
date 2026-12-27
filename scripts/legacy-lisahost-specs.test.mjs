import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeProduct } from "../product.js";

test("only known historical LisaHost network projections restore explicit allowances", () => {
  const raw = { features: { 带宽: "50Mbps", 月流量: "500GB", IP: "共享1 IPv4", NAT端口: "2 TCP/UDP" } };
  const base = {
    id: "fixture", provider: "LisaHost", adapter: "whmcs_group", status: "unknown",
    bandwidth: "50Mbps / 共享1 IPv4", raw
  };
  const oldMonthly = "50Mbps / 月流量 500GB / 共享1 IPv4";
  const current = oldMonthly + " / NAT端口 2 TCP/UDP";
  const cases = [
    [base, current],
    [{ ...base, bandwidth: oldMonthly }, current],
    [{ ...base, bandwidth: current }, current],
    [{ ...base, bandwidth: "Different existing evidence" }, "Different existing evidence"],
    [{ ...base, raw: { features: { ...raw.features, 月流量: "不限" } } }, "50Mbps / 月流量 不限 / 共享1 IPv4 / NAT端口 2 TCP/UDP"],
    [{ ...base, raw: { features: { ...raw.features, 月流量: null, NAT端口: {} } } }, base.bandwidth],
    [{ ...base, status: "error" }, base.bandwidth],
    [{ ...base, status: "blocked" }, base.bandwidth],
    [{ ...base, provider: "Other provider" }, base.bandwidth],
    [{ ...base, adapter: "other" }, base.bandwidth]
  ];
  for (const [sample, expected] of cases) {
    const original = structuredClone(sample);
    const normalized = normalizeProduct(sample, 0);
    assert.equal(normalized.bandwidth, expected);
    assert.deepEqual(sample, original, "do not modify the historical input");
    assert.deepEqual(normalized.raw, original.raw);
  }
  assert.match(normalizeProduct(base, 0)._searchText, /月流量 500gb/);
  assert.match(normalizeProduct(base, 0)._searchText, /nat端口 2 tcp\/udp/);
});
