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

test("historical LisaHost restrictions receive a single evidence-backed risk tag", () => {
  const warning = { value: "refund-limited", label: "退款限制", severity: "medium" };
  const other = { value: "order-only", label: "仅证明可下单", severity: "medium" };
  const none = { value: "no-extra-risk", label: "未见额外风险", severity: "low" };
  const row = (refund, changes = {}) => ({ provider: "LisaHost", adapter: "whmcs_group",
    status: "available", riskTags: [other], raw: { features: { 退款: refund } }, ...changes });
  for (const terms of ["无", "特殊产品，无", "特殊产品，仅退网站余额", " 特殊产品 , 仅退网站余额 "]) {
    const source = row(terms, { riskTags: [other, none] });
    const view = normalizeProduct(source, 0);
    assert.deepEqual(view.riskTags, [other, warning]);
    assert.deepEqual(normalizeProduct(view, 0).riskTags, view.riskTags);
    assert.deepEqual(source.riskTags, [other, none]);
    assert.equal(view.raw, source.raw);
  }
  for (const sample of [
    row("48小时不满意，无条件"), row(""), row(null), row({}), row("并非无退款"),
    row("无", { provider: "Other" }), row("无", { adapter: "other" }),
    row("无", { status: "error" }), row("无", { status: "blocked" }),
    row("无", { riskTags: undefined }), row("无", { riskTags: [other, warning] })
  ]) assert.deepEqual(normalizeProduct(sample, 0).riskTags, sample.riskTags);
});
