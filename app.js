import { hasBlockedCatalogFallback, parseWebOrderUrl } from "./evidence.js";
import { state } from "./state.js";
import { setText, setHidden, countUp, refreshClock, debounce, formatDateTime, formatRelativeAge, timestampAgeMs, text, escapeHtml, safeUrl } from "./util.js";
import { statusLabels, categoryNames, ipTypeCategories, ipTypeOrder, priceBands, evidenceSummaryLabels, statusClass, statusRank, normalizeProduct, numericStockCount, hasAvailabilityBasis } from "./product.js";
import { facetValue, filterBaseProducts, filteredProducts, visibleProducts } from "./filter.js";

let dataLoadError = "";
let latestLoad = 0;
// GitHub delays the */30 schedule: from 2026-10-28 to 2026-11-24, 100 scheduled
// monitor runs were 3.3-11.8 h apart (median 6.6 h). 18 h stays quiet for a
// normal delayed run and flags a snapshot once a run has clearly been missed.
const snapshotStaleAfterMs = 18 * 60 * 60 * 1000;

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme");
  const next = current === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try {
    localStorage.setItem("fff-ui-theme", next);
  } catch {
    /* localStorage 不可用时忽略 */
  }
  syncThemeToggle();
}

function syncThemeToggle() {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    btn.textContent = isDark ? "☀" : "☾";
  });
}

function renderEvidenceBadge(product) {
  const badge = product._evidenceBadge;
  return `<span class="chip chip-evidence ${escapeHtml(badge.className)}">${escapeHtml(badge.label)}</span>`;
}

function riskTagSeverity(tag) {
  const severity = String(tag?.severity || "").toLowerCase();
  return severity === "low" || severity === "medium" || severity === "high" ? severity : "medium";
}

function renderRiskTags(product) {
  const tags = Array.isArray(product.riskTags) ? product.riskTags : [];
  return tags
    .filter((tag) => tag && hasDisplayValue(tag.label))
    .map((tag) => {
      const severity = riskTagSeverity(tag);
      const title = hasDisplayValue(tag.value) ? text(tag.value) : text(tag.label);
      return `<span class="chip chip-risk is-${escapeHtml(severity)}" title="${escapeHtml(title)}">${escapeHtml(text(tag.label))}</span>`;
    })
    .join("");
}

function productAction(product) {
  const checkout = product.status === "available" ? parseWebOrderUrl(product.orderUrl) : null;
  if (checkout) {
    return { href: checkout.href, text: "直达购买", soft: false };
  }
  return { href: safeUrl(product.sourceUrl || product.finalUrl), text: "查看源", soft: true };
}

function hasDisplayValue(value) {
  if (value === undefined || value === null) return false;
  const valueText = String(value).trim();
  return valueText !== "" && valueText !== "-" && valueText !== "—";
}

function displayValue(value, fallback) {
  return hasDisplayValue(value) ? text(value) : fallback;
}

const monthlyFormat = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 6 });

function renderPrice(product) {
  let display = displayValue(product.price, "价格未标明");
  // The historical YINNET summary stored a bare USD amount but kept its
  // original starting-price line in the note, before the CPU feature.
  if (product.provider === "YINNET" && product.adapter === "lagom_product_list" &&
      product.status !== "blocked" && product.status !== "error" &&
      typeof product.price === "string" && /^\$\d+(?:\.\d+)? USD$/.test(product.price) &&
      typeof product.note === "string") {
    const quote = `起 ${product.price} 月繳`;
    if (product.note === quote || product.note.startsWith(`${quote} / CPU：`)) display = quote;
  }
  const original = escapeHtml(display);
  const quote = product._recurringQuote;
  if (!quote || quote.months === 1) return original;
  return `${original} <small>（月均 ${escapeHtml(monthlyFormat.format(quote.monthly))} ${escapeHtml(quote.unit)}）</small>`;
}

function renderPlanTerms(product) {
  const features = product.raw?.features;
  const refund = features?.["退款"];
  const terms = typeof refund === "string" && hasDisplayValue(refund) ? refund.trim() : "本条记录未收录";
  const value = features?.["时长"];
  // Some historical provider text includes a stray backspace before the purchase limit.
  const duration = typeof value === "string" ? value.replaceAll("\b", "").trim() : "";
  const durationRow = hasDisplayValue(duration)
    ? `<div><dt>时长（来源记录）</dt><dd>${escapeHtml(duration)}</dd></div>` : "";
  return durationRow + `<div><dt>退款条款（来源记录）</dt><dd>${escapeHtml(terms)}</dd></div>`;
}

function renderSpecCell(product) {
  const lines = [];
  if (hasDisplayValue(product.hardware)) {
    lines.push(`<span class="spec-line spec-hw">${escapeHtml(text(product.hardware))}</span>`);
  }
  if (hasDisplayValue(product.bandwidth)) {
    lines.push(`<span class="spec-line spec-bw">${escapeHtml(text(product.bandwidth))}</span>`);
  }
  return lines.length > 0 ? lines.join("") : '<span class="spec-empty">规格未标明</span>';
}

function renderStockRow(product) {
  const stock = numericStockCount(product);
  return `<div><dt>库存</dt><dd>${stock !== null ? escapeHtml(String(stock)) : "未注明"}</dd></div>`;
}

function detailRowHtml(product) {
  const sourceHref = safeUrl(product.sourceUrl || product.finalUrl);
  return `
    <tr class="row-detail">
      <td colspan="11">
        <div class="row-detail-inner">
          <dl class="detail-grid">
            <div><dt>产品</dt><dd>${escapeHtml(text(product.name))}</dd></div>
            <div><dt>商家</dt><dd>${escapeHtml(text(product.provider))}</dd></div>
            <div><dt>区域 / 线路</dt><dd>${escapeHtml(text(product.region))} · ${escapeHtml(text(product.route))}</dd></div>
            <div><dt>IP 类型</dt><dd>${escapeHtml(product._ipType.label)}</dd></div>
            <div><dt>硬件配置</dt><dd>${escapeHtml(displayValue(product.hardware, "配置未标明"))}</dd></div>
            <div><dt>流量 / 带宽</dt><dd>${escapeHtml(displayValue(product.bandwidth, "流量未标明"))}</dd></div>
            <div><dt>价格</dt><dd>${renderPrice(product)}</dd></div>
            ${renderStockRow(product)}
            <div><dt>状态</dt><dd>${escapeHtml(text(product.statusLabel, statusLabels[product.status] ?? product.status))}</dd></div>
            <div><dt>证据口径</dt><dd>${escapeHtml(product._evidenceBadge.label)}</dd></div>
            <div><dt>风险标签</dt><dd class="detail-risk-tags">${renderRiskTags(product) || "—"}</dd></div>
            ${renderPlanTerms(product)}
            <div><dt>抓取时间</dt><dd>${escapeHtml(formatDateTime(product.fetchedAt))}</dd></div>
            <div><dt>来源</dt><dd><a href="${escapeHtml(sourceHref)}" target="_blank" rel="nofollow noopener">${escapeHtml(text(product.sourceUrl || product.finalUrl, "—"))}</a></dd></div>
          </dl>
          <p class="detail-evidence">${escapeHtml(text(product.evidence))}</p>
        </div>
      </td>
    </tr>
  `;
}

function renderTable(animate = false) {
  document.querySelectorAll("[data-title-category]").forEach((node) => {
    node.textContent = categoryNames[state.activeCategory];
  });
  syncTableSortIndicator();
  if (!state.payload && !dataLoadError) {
    renderPendingInventory();
    return;
  }
  const list = visibleProducts();
  if (list.length === 0) {
    renderEmpty(dataLoadError || "没有符合当前筛选条件的真实监控记录。");
    renderSelectedCount();
    return;
  }

  const tableBody = document.querySelector("[data-products]");
  if (tableBody) {
    tableBody.innerHTML = list
      .map((product) => {
        const checked = state.selected.has(product._stableKey) ? "checked" : "";
        const isOpen = state.expanded.has(product._stableKey);
        const action = productAction(product);
        const ipType = product._ipType;
        const main = `
          <tr data-key="${escapeHtml(product._stableKey)}" class="${isOpen ? "is-open" : ""}">
            <td class="cell-check"><span class="cell-compare-bar"></span><input data-select="${escapeHtml(product._stableKey)}" type="checkbox" ${checked} aria-label="选择 ${escapeHtml(text(product.provider))} ${escapeHtml(text(product.name))} 对比" /></td>
            <td class="cell-rec">${product.recommended ? '<span class="rec">推荐</span>' : '<span class="dash">—</span>'}</td>
            <td class="cell-product">
              <a class="prov" href="${escapeHtml(action.href)}" target="_blank" rel="nofollow sponsored noopener">${escapeHtml(text(product.provider))}</a>
              <button class="prov-sub" data-toggle-detail type="button" aria-expanded="${isOpen}" aria-label="${escapeHtml(text(product.name))}的产品详情">${escapeHtml(text(product.name))}</button>
            </td>
            <td>${escapeHtml(text(product.region))}</td>
            <td class="cell-note">${escapeHtml(text(product.note || product.evidence))}</td>
            <td><span class="chip chip-ip ${escapeHtml(ipType.className)}">${escapeHtml(ipType.label)}</span></td>
            <td>${escapeHtml(text(product.route))}</td>
            <td class="cell-spec">${renderSpecCell(product)}</td>
            <td class="cell-price"><strong>${renderPrice(product)}</strong></td>
            <td class="cell-status">
              <span class="chip chip-status ${escapeHtml(statusClass(product.status))}">${escapeHtml(text(product.statusLabel, statusLabels[product.status] ?? product.status))}</span>
              ${renderEvidenceBadge(product)}
              ${renderRiskTags(product)}
            </td>
            <td><a class="link ${action.soft ? "is-soft" : ""}" href="${escapeHtml(action.href)}" target="_blank" rel="nofollow sponsored noopener">${action.text}</a></td>
          </tr>
        `;
        return isOpen ? main + detailRowHtml(product) : main;
      })
      .join("");

    tableBody.querySelectorAll("tr:not(.row-detail)").forEach((tr, i) => {
      if (animate) {
        tr.style.animation = "fadeUp 0.34s cubic-bezier(.4,0,.2,1) both";
        tr.style.animationDelay = `${Math.min(i, 14) * 16}ms`;
      } else {
        tr.style.animation = "none";
      }
    });
  }
  renderMobileCards(list);
  renderResultCount(list.length);
  bindRowSelection();
  renderSelectedCount();
}

function toggleRow(tr) {
  const key = tr.dataset.key;
  if (!key) return;
  const product = state.products.find((item) => item._stableKey === key);
  if (!product) return;
  const isOpen = state.expanded.has(key);
  tr.querySelector("[data-toggle-detail]")?.setAttribute("aria-expanded", String(!isOpen));
  if (isOpen) {
    state.expanded.delete(key);
    tr.classList.remove("is-open");
    const next = tr.nextElementSibling;
    if (next && next.classList.contains("row-detail")) next.remove();
  } else {
    state.expanded.add(key);
    tr.classList.add("is-open");
    tr.insertAdjacentHTML("afterend", detailRowHtml(product));
  }
}

function renderMobileCards(list, emptyMessage = "没有符合当前筛选条件的真实监控记录。") {
  const container = document.querySelector("[data-mobile-products]");
  if (!container) return;
  if (list.length === 0) {
    container.innerHTML = `<p class="empty-row">${escapeHtml(emptyMessage)}</p>`;
    return;
  }
  container.innerHTML = list
    .map((product) => {
      const checked = state.selected.has(product._stableKey) ? "checked" : "";
      const action = productAction(product);
      const sourceHref = safeUrl(product.sourceUrl || product.finalUrl);
      const fetchedAt = formatDateTime(product.fetchedAt);
      const overview = hasDisplayValue(product.note) ? product.note : product.evidence;
      const evidenceDetails = [
        hasDisplayValue(product.evidence) && product.evidence !== overview
          ? `<p class="detail-evidence">${escapeHtml(text(product.evidence))}</p>` : "",
        fetchedAt !== "-" ? `<p>抓取时间：${escapeHtml(fetchedAt)}</p>` : "",
        sourceHref !== "#" && sourceHref !== action.href
          ? `<p><a href="${escapeHtml(sourceHref)}" target="_blank" rel="nofollow noopener">查看记录来源</a></p>` : ""
      ].join("");
      return `
        <article class="mobile-product-card">
          <div class="mobile-card-head">
            <label>
              <input data-select="${escapeHtml(product._stableKey)}" type="checkbox" ${checked} aria-label="选择 ${escapeHtml(text(product.provider))} ${escapeHtml(text(product.name))} 对比" />
              <span>${escapeHtml(text(product.provider))}</span>
            </label>
            ${product.recommended ? '<span class="rec">推荐</span>' : ""}
          </div>
          <h3>${escapeHtml(text(product.name))}</h3>
          <p>${escapeHtml(text(overview))}</p>
          <dl>
            <div><dt>区域</dt><dd>${escapeHtml(text(product.region))}</dd></div>
            <div><dt>类型</dt><dd><span class="chip chip-ip ${escapeHtml(product._ipType.className)}">${escapeHtml(product._ipType.label)}</span></dd></div>
            <div><dt>线路</dt><dd>${escapeHtml(text(product.route))}</dd></div>
            <div><dt>配置</dt><dd>${escapeHtml(displayValue(product.hardware, "配置未标明"))}</dd></div>
            <div><dt>流量</dt><dd>${escapeHtml(displayValue(product.bandwidth, "流量未标明"))}</dd></div>
            <div><dt>价格</dt><dd><strong>${renderPrice(product)}</strong></dd></div>
            ${renderStockRow(product)}
            <div><dt>状态</dt><dd><span class="chip chip-status ${escapeHtml(statusClass(product.status))}">${escapeHtml(text(product.statusLabel, statusLabels[product.status] ?? product.status))}</span></dd></div>
            <div><dt>证据</dt><dd>${renderEvidenceBadge(product)}</dd></div>
            <div><dt>风险</dt><dd class="detail-risk-tags">${renderRiskTags(product) || "—"}</dd></div>
            ${renderPlanTerms(product)}
          </dl>
          ${evidenceDetails ? `<details><summary>查看监控证据</summary>${evidenceDetails}</details>` : ""}
          <a class="link ${action.soft ? "is-soft" : ""}" href="${escapeHtml(action.href)}" target="_blank" rel="nofollow sponsored noopener">${action.text}</a>
        </article>
      `;
    })
    .join("");
}

function renderEmpty(message) {
  const tableBody = document.querySelector("[data-products]");
  if (tableBody) {
    tableBody.innerHTML = `
      <tr>
        <td class="empty-row" colspan="11">${escapeHtml(message)}</td>
      </tr>
    `;
  }
  renderMobileCards([], message);
  renderResultCount(0);
}

function renderResultCount(count) {
  const total = filterBaseProducts().length;
  document.querySelectorAll("[data-result-count]").forEach((node) => {
    node.textContent = `显示 ${count} / ${total} 条`;
  });
}

// The main dock follows the whole inventory. Keep a keyboard-reachable action
// beside chosen rows as well, without rerendering (and blurring) the checkbox.
function syncInlineComparisons() {
  document.querySelectorAll("[data-select]").forEach((input) => {
    // A button inside the mobile checkbox label would also toggle selection.
    const anchor = input.closest("label") || input;
    const next = anchor.nextElementSibling;
    const button = next?.hasAttribute("data-compare-here") ? next : null;
    if (state.selected.size < 2 || !state.selected.has(input.dataset.select)) {
      button?.remove();
    } else if (!button) {
      anchor.insertAdjacentHTML("afterend", '<button type="button" data-compare-here aria-haspopup="dialog" aria-label="对比已选方案">对比</button>');
      anchor.nextElementSibling.addEventListener("click", openCompare);
    }
  });
}

function renderSelectedCount() {
  syncInlineComparisons();
  document.querySelectorAll("[data-selected-count]").forEach((node) => {
    node.textContent = String(state.selected.size);
  });
  document.querySelectorAll("[data-open-compare]").forEach((button) => {
    button.disabled = state.selected.size < 2;
  });
}

function bindRowSelection() {
  document.querySelectorAll("[data-select]").forEach((input) => {
    input.addEventListener("change", () => {
      if (input.checked) state.selected.add(input.dataset.select);
      else state.selected.delete(input.dataset.select);
      const escapedKey = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(input.dataset.select) : input.dataset.select.replaceAll('"', '\\"');
      document.querySelectorAll(`[data-select="${escapedKey}"]`).forEach((peer) => {
        peer.checked = input.checked;
      });
      renderSelectedCount();
    });
  });
}

function syncActiveCategory() {
  document.querySelectorAll("[data-category]").forEach((item) => {
    const active = item.dataset.category === state.activeCategory;
    item.classList.toggle("is-active", active);
    item.setAttribute("aria-pressed", String(active));
  });
}

function renderIpDist() {
  const container = document.querySelector("[data-ip-dist]");
  if (!container) return;
  if (!state.payload) {
    container.textContent = dataLoadError ? "类型分布未知" : "等待监控数据";
    return;
  }
  const total = state.products.length || 1;
  container.innerHTML = ipTypeCategories
    .map((cat) => {
      const count = state.products.filter((p) => p._ipType.value === cat.value).length;
      const pct = ((count / total) * 100).toFixed(1);
      return `
        <button class="dist-row" data-category="${cat.value}" type="button"${count === 0 ? " disabled" : ""}>
          <span class="dist-dot" style="--c:${cat.dot}"></span>
          <span class="dist-name">${cat.label}</span>
          <span class="dist-track"><span class="dist-fill" style="--c:${cat.dot};width:${pct}%"></span></span>
          <span class="dist-count">${count}</span>
          <span class="dist-pct">${pct}%</span>
        </button>
      `;
    })
    .join("");
  container.querySelectorAll("[data-category]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeCategory = btn.dataset.category;
      syncActiveCategory();
      renderFilteredInventory(true);
      document.querySelector("#products")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
  syncActiveCategory();
}

function renderCounts() {
  const counts = { all: state.products.length };
  for (const cat of ipTypeCategories) {
    counts[cat.value] = state.products.filter((p) => p._ipType.value === cat.value).length;
  }

  for (const [category, count] of Object.entries(counts)) {
    setText(`[data-count-${category}]`, state.payload ? count : "-");
    if (category !== "all") setHidden(`[data-category="${category}"]`, Boolean(state.payload) && count === 0);
  }

  // Only a loaded snapshot can establish that a category has disappeared.
  if (state.payload && state.activeCategory !== "all" && counts[state.activeCategory] === 0) {
    state.activeCategory = "all";
  }
  syncActiveCategory();
  renderIpDist();
}

function blockedFallbackSourceCount() {
  return new Set(state.products.filter(hasBlockedCatalogFallback).map((product) => product.sourceId)).size;
}

function renderFreshness(fallbackSources = blockedFallbackSourceCount()) {
  if (!state.payload) return;
  const { generatedAt, summary } = state.payload;
  const now = Date.now();
  const ageMs = timestampAgeMs(generatedAt, now);
  const timeUnknown = ageMs === null;
  const stale = !timeUnknown && ageMs >= snapshotStaleAfterMs;
  const sourceProblems = (summary.blocked ?? 0) + (summary.error ?? 0) > 0 || fallbackSources > 0;
  const freshness = timeUnknown ? "快照时间未知" : stale ? "快照已过期" : "已发布快照";
  const statusText = timeUnknown || stale ? freshness : sourceProblems ? "监控有异常源" : "监控快照已加载";

  setText("[data-sync]", timeUnknown ? "-" : formatDateTime(generatedAt));
  setText("[data-trust-age]", formatRelativeAge(generatedAt, now));
  setText("[data-trust-freshness]", freshness);
  document.querySelectorAll("[data-monitor-status]").forEach((status) => {
    status.textContent = statusText;
    status.classList.toggle("has-warning", timeUnknown || stale || sourceProblems);
  });
}

function renderSummary() {
  if (!state.payload) {
    document.querySelectorAll("[data-monitor-status]").forEach((status) => {
      status.textContent = dataLoadError ? "本站数据加载失败" : "加载监控数据中";
      status.classList.toggle("has-warning", Boolean(dataLoadError));
    });
    setText("[data-stat-total]", "-");
    setText("[data-stat-available]", "-");
    setText("[data-stat-unavailable]", "-");
    setText("[data-stat-sources]", "-");
    setText("[data-sync]", "-");
    setText("[data-trust-state]", dataLoadError ? "本站监控数据不可用" : "等待监控数据");
    setText("[data-evidence-summary]", "-");
    setText("[data-monitor-summary]", dataLoadError ? "监控数据不可用" : "监控数据尚未加载。");
    setText("[data-trust-age]", "-");
    setText("[data-trust-freshness]", dataLoadError ? "当前库存未知" : "加载中");
    renderRing();
    return;
  }

  countUp(document.querySelector("[data-stat-total]"), state.payload.summary.total);
  countUp(document.querySelector("[data-stat-available]"), state.payload.summary.available ?? 0);
  countUp(document.querySelector("[data-stat-unavailable]"), state.payload.summary.unavailable ?? 0);
  countUp(document.querySelector("[data-stat-sources]"), state.payload.sourceCount);

  const { summary } = state.payload;
  const evidenceCounts = new Map();
  for (const product of state.products) {
    const level = product._evidenceBadge.value;
    evidenceCounts.set(level, (evidenceCounts.get(level) ?? 0) + 1);
  }
  setText("[data-trust-state]", `已加载 ${state.products.length} 条记录`);
  const fallbackSources = blockedFallbackSourceCount();
  const fallbackNote = fallbackSources ? ` · ${fallbackSources} 个来源使用第三方快照（官方目录访问受阻）` : "";
  setText("[data-monitor-summary]", `未取得数据：访问受阻 ${summary.blocked ?? 0} 条 · 抓取失败 ${summary.error ?? 0} 条${fallbackNote}`);
  setText("[data-evidence-summary]", [...evidenceSummaryLabels]
    .filter(([level]) => evidenceCounts.has(level))
    .map(([level, label]) => `${label} ${evidenceCounts.get(level)} 条`)
    .join(" · "));
  renderFreshness(fallbackSources);
  renderRing();
}

function renderRing() {
  const ring = document.querySelector("[data-ring]");
  const pctEl = document.querySelector("[data-ring-pct]");
  if (!ring || !pctEl) return;
  const C = 2 * Math.PI * 52;
  if (!state.payload) {
    ring.style.strokeDashoffset = String(C);
    pctEl.textContent = "-";
    return;
  }
  const total = state.payload.summary.total || 1;
  const avail = state.payload.summary.available ?? 0;
  const pct = avail / total;
  ring.style.strokeDashoffset = String(C * (1 - pct));
  pctEl.textContent = `${Math.round(pct * 100)}%`;
}

function renderPendingInventory() {
  renderSkeleton();
  renderMobileCards([], "加载监控数据中…");
  setText("[data-result-count]", "加载中…");
}

function renderSkeleton() {
  const tableBody = document.querySelector("[data-products]");
  if (!tableBody) return;
  tableBody.innerHTML = Array.from({ length: 8 }, (_, i) => `
    <tr class="skel-row">
      <td colspan="11"><span class="skel" style="width:${58 + (i % 3) * 12}%"></span></td>
    </tr>
  `).join("");
}

function openCompare() {
  const chosen = state.products.filter((product) => state.selected.has(product._stableKey));
  const grid = document.querySelector("[data-compare-grid]");
  if (!grid) return;
  grid.innerHTML = chosen
    .map(
      (product) => `
        <article class="compare-card">
          <h3>${escapeHtml(text(product.provider))}</h3>
          <p>${escapeHtml(text(product.name))}</p>
          <dl>
            <div><dt>区域</dt><dd>${escapeHtml(text(product.region))}</dd></div>
            <div><dt>类型</dt><dd>${escapeHtml(product._ipType.label)}</dd></div>
            <div><dt>线路</dt><dd>${escapeHtml(text(product.route))}</dd></div>
            <div><dt>配置</dt><dd>${escapeHtml(displayValue(product.hardware, "配置未标明"))}</dd></div>
            <div><dt>流量</dt><dd>${escapeHtml(displayValue(product.bandwidth, "流量未标明"))}</dd></div>
            <div><dt>价格</dt><dd>${renderPrice(product)}</dd></div>
            ${renderStockRow(product)}
            <div><dt>状态</dt><dd>${escapeHtml(text(product.statusLabel, statusLabels[product.status] ?? product.status))}</dd></div>
            <div><dt>证据</dt><dd>${escapeHtml(product._evidenceBadge.label)}</dd></div>
            <div><dt>风险</dt><dd class="detail-risk-tags">${renderRiskTags(product) || "—"}</dd></div>
            ${renderPlanTerms(product)}
            <div><dt>抓取</dt><dd>${escapeHtml(formatDateTime(product.fetchedAt))}</dd></div>
          </dl>
          <p class="evidence">${escapeHtml(text(product.evidence))}</p>
        </article>
      `
    )
    .join("");
  document.querySelector("[data-compare-dialog]")?.showModal();
}

// Comparisons refer to a specific inventory snapshot. Refreshes already
// discard its selections, so the corresponding dialog must not outlive it.
function invalidateComparison() {
  state.selected.clear();
  const dialog = document.querySelector("[data-compare-dialog]");
  if (dialog?.open) dialog.close();
  const grid = document.querySelector("[data-compare-grid]");
  if (grid) grid.innerHTML = "";
}

function countedOptions(list, valueGetter, labelGetter = valueGetter, retained) {
  const counts = new Map();
  if (retained) {
    const value = valueGetter(retained);
    counts.set(value, { value, label: labelGetter(retained), count: 0 });
  }
  for (const item of list) {
    const value = valueGetter(item);
    if (!value) continue;
    const current = counts.get(value) || { value, label: labelGetter(item), count: 0 };
    current.count += 1;
    counts.set(value, current);
  }
  return [...counts.values()].sort((a, b) => text(a.label, "").localeCompare(text(b.label, ""), "zh-CN"));
}

function populateSelect(selector, allLabel, options, currentValue) {
  document.querySelectorAll(selector).forEach((select) => {
    if (!(select instanceof HTMLSelectElement)) return;
    const previous = options.some((option) => option.value === currentValue) ? currentValue : "";
    select.innerHTML = [
      `<option value="">${escapeHtml(allLabel)}</option>`,
      ...options.map((option) => `<option value="${escapeHtml(option.value)}">${escapeHtml(`${option.label} (${option.count})`)}</option>`)
    ].join("");
    select.value = previous;
  });
}

const filterMenus = [
  { key: "region", label: "全部区域" },
  { key: "provider", label: "全部商家" },
  { key: "ipType", attribute: "ip-type", label: "全部 IP 类型", optionLabel: (p) => p._ipType.label,
    rank: (value) => ipTypeOrder.indexOf(value) },
  { key: "status", label: "全部状态", optionLabel: (p) => statusLabels[p.status] ?? p.statusLabel ?? p.status,
    rank: statusRank },
  { key: "price", label: "全部价格", optionLabel: (p) => priceBands.find((band) => band.value === facetValue.price(p)).label,
    rank: (value) => priceBands.findIndex((band) => band.value === value) }
];

function hydrateFilterOptions() {
  // Reconcile all selections against the whole snapshot before counting any
  // facet. A failed load or a temporarily empty intersection must not clear one.
  const retained = new Map();
  for (const { key } of filterMenus) {
    if (state.filters[key] === "") continue;
    const selected = state.products.find((product) => facetValue[key](product) === state.filters[key]);
    if (selected) retained.set(key, selected);
    else if (state.payload) state.filters[key] = "";
  }
  for (const { key, attribute = key, label, optionLabel, rank } of filterMenus) {
    const options = countedOptions(filteredProducts(key), facetValue[key], optionLabel, retained.get(key));
    if (rank) options.sort((a, b) => rank(a.value) - rank(b.value));
    populateSelect(`[data-filter-${attribute}]`, label, options, state.filters[key]);
  }
}

function renderFilteredInventory(animate = false) {
  hydrateFilterOptions();
  renderTable(animate);
}

function syncFilterControls() {
  document.querySelectorAll("[data-search]").forEach((input) => {
    input.value = state.filters.search;
  });
  const selectBindings = [
    ["[data-filter-region]", state.filters.region],
    ["[data-filter-provider]", state.filters.provider],
    ["[data-filter-ip-type]", state.filters.ipType],
    ["[data-filter-status]", state.filters.status],
    ["[data-filter-price]", state.filters.price]
  ];
  for (const [selector, value] of selectBindings) {
    document.querySelectorAll(selector).forEach((select) => {
      if ("value" in select) select.value = value;
    });
  }
}

function resetFilters() {
  state.filters.search = "";
  state.filters.region = "";
  state.filters.provider = "";
  state.filters.ipType = "";
  state.filters.status = "";
  state.filters.price = "";
  syncFilterControls();
  renderFilteredInventory(true);
}

const debouncedRender = debounce(() => renderFilteredInventory(), 200);

function syncTableSortIndicator() {
  document.querySelectorAll("[data-sort-col]").forEach((th) => {
    const active = th.dataset.sortCol === state.activeSort;
    th.classList.toggle("is-active", active);
    if (active) th.setAttribute("aria-sort", state.activeSort === "region" ? "ascending" : "other");
    else th.removeAttribute("aria-sort");
  });
}

function bindFilterControl(selector, key) {
  document.querySelectorAll(selector).forEach((control) => {
    const eventName = key === "search" ? "input" : "change";
    control.addEventListener(eventName, (event) => {
      state.filters[key] = event.target.value;
      if (key === "search") debouncedRender();
      else renderFilteredInventory();
    });
  });
}

function bindControls() {
  document.querySelectorAll("[data-category]").forEach((button) => {
    button.addEventListener("click", () => {
      state.activeCategory = button.dataset.category;
      syncActiveCategory();
      renderFilteredInventory(true);
      document.querySelector("#products")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  document.querySelectorAll("[data-sort]").forEach((sort) => {
    sort.addEventListener("change", (event) => {
      state.activeSort = event.target.value;
      syncTableSortIndicator();
      renderTable(true);
    });
  });

  document.querySelectorAll("[data-sort-col]").forEach((th) => {
    th.querySelector("button").addEventListener("click", () => {
      state.activeSort = th.dataset.sortCol;
      document.querySelectorAll("[data-sort]").forEach((sel) => {
        if (sel instanceof HTMLSelectElement) sel.value = state.activeSort;
      });
      syncTableSortIndicator();
      renderTable(true);
    });
  });

  // These filters are applied in memory. Enter in the search box must not
  // submit a GET and restart the page with its default inventory state.
  document.querySelector("[data-filter-form]")?.addEventListener("submit", (event) => event.preventDefault());
  bindFilterControl("[data-search]", "search");
  bindFilterControl("[data-filter-region]", "region");
  bindFilterControl("[data-filter-provider]", "provider");
  bindFilterControl("[data-filter-ip-type]", "ipType");
  bindFilterControl("[data-filter-status]", "status");
  bindFilterControl("[data-filter-price]", "price");

  document.querySelectorAll("[data-filter-reset]").forEach((button) => {
    button.addEventListener("click", resetFilters);
  });
  document.querySelectorAll("[data-refresh]").forEach((button) => {
    button.addEventListener("click", () => loadMonitorData());
  });
  document.querySelectorAll("[data-open-compare]").forEach((button) => {
    button.addEventListener("click", openCompare);
  });
  document.querySelectorAll("[data-clear-compare]").forEach((button) => {
    button.addEventListener("click", () => {
      state.selected.clear();
      renderTable(false);
    });
  });

  const tableBody = document.querySelector("[data-products]");
  tableBody?.addEventListener("click", (event) => {
    const tr = event.target.closest("tr");
    if (!tr || !tableBody.contains(tr) || tr.classList.contains("row-detail")) return;
    if (event.target.closest("input, a, button") && !event.target.closest("[data-toggle-detail]")) return;
    toggleRow(tr);
  });

  const toTop = document.querySelector("[data-to-top]");
  if (toTop) {
    window.addEventListener(
      "scroll",
      () => {
        toTop.classList.toggle("is-visible", window.scrollY > 500);
      },
      { passive: true }
    );
    toTop.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
  }

  document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    btn.addEventListener("click", toggleTheme);
  });
  syncThemeToggle();
}

// Gate the summary used by the counters, availability ring and source-health
// banner on the same rows as the inventory. Older summaries can omit zeroes.
function checkInventoryCounts({ products, summary, sourceCount }) {
  if (!Array.isArray(products) || !products.length) throw new Error("快照缺少产品记录");
  if (summary?.total !== products.length) throw new Error("快照记录与汇总数量不一致");
  const counts = new Map(Object.keys(statusLabels).map((status) => [status, 0]));
  const sources = new Set();
  const ids = new Set();
  for (const row of products) {
    if (typeof row?.id !== "string" || !row.id.trim()) throw new Error("快照记录缺少产品标识");
    if (ids.has(row.id)) throw new Error("快照产品标识重复");
    ids.add(row.id);
    if (!counts.has(row?.status)) throw new Error("快照记录状态不明");
    if (typeof row.sourceId !== "string" || !row.sourceId.trim()) throw new Error("快照记录缺少来源标识");
    // Match publication's quantity checks without requiring newer optional fields.
    const count = row.stockCount;
    if (count != null && (!Number.isSafeInteger(count) || count < 0)) throw new Error("快照库存数量无效");
    if (row.status === "available" && count === 0) throw new Error("可订购记录与零库存矛盾");
    if (row.evidenceLevel?.value === "stock-count" && !(Number.isSafeInteger(count) && count > 0)) throw new Error("精确库存证据缺少正整数数量");
    counts.set(row.status, counts.get(row.status) + 1);
    sources.add(row.sourceId);
  }
  for (const [status, count] of counts) {
    if (Object.hasOwn(summary, status) ? summary[status] !== count : count !== 0) {
      throw new Error("快照状态汇总与记录不一致");
    }
  }
  if (sourceCount !== sources.size) throw new Error("快照来源数量与记录不一致");
}

async function loadMonitorData() {
  const load = ++latestLoad;
  refreshClock();
  dataLoadError = "";
  if (!state.payload) {
    renderCounts();
    renderSummary();
    renderPendingInventory();
  } else {
    renderSkeleton();
  }
  try {
    const response = await fetch(`data/products.json?t=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (load !== latestLoad) return;
    checkInventoryCounts(payload ?? {});
    const products = payload.products.map(normalizeProduct);
    // Older Reader rows put their catalog in orderUrl. Check the normalized
    // record, after that link has been restored to its role as a source.
    if (products.some((row) => row.status === "available" && !hasAvailabilityBasis(row))) {
      throw new Error("可订购记录缺少订购入口或库存证据");
    }
    state.products = products;
    state.payload = payload;
    invalidateComparison();
    renderCounts();
    renderSummary();
    renderFilteredInventory(true);
    syncFilterControls();
  } catch (error) {
    if (load !== latestLoad) return;
    dataLoadError = `本站监控数据加载失败：${error.message}。当前库存未知。`;
    state.payload = null;
    state.products = [];
    invalidateComparison();
    hydrateFilterOptions();
    renderCounts();
    renderSummary();
    renderEmpty(dataLoadError);
    renderSelectedCount();
  }
}

refreshClock();
renderSummary();
bindControls();
loadMonitorData();
setInterval(refreshClock, 1000);
setInterval(renderFreshness, 60_000);
