import { isObservationTime } from "./scripts/observation-time.mjs";

const countAnimations = new WeakMap();

export function formatClock(date) {
  return date.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function formatDateTime(value) {
  if (!isObservationTime(value)) return "-";
  const date = new Date(value);
  return `${date.toLocaleDateString("zh-CN")} ${formatClock(date)}`;
}

export function text(value, fallback = "-") {
  if (value === undefined || value === null || value === "") return fallback;
  return String(value);
}

export function escapeHtml(value) {
  return text(value, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function safeUrl(value) {
  const href = text(value, "");
  if (!href) return "#";
  try {
    const url = new URL(href, window.location.href);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
  } catch {
    return "#";
  }
  return "#";
}

export function normalizeSearch(value) {
  return text(value, "").normalize("NFKC").toLocaleLowerCase("zh-CN");
}

export function timestampAgeMs(value, now = Date.now()) {
  if (!isObservationTime(value)) return null;
  const ageMs = now - Date.parse(value);
  return Number.isFinite(ageMs) && ageMs >= 0 ? ageMs : null;
}

export function formatRelativeAge(value, now = Date.now()) {
  const ageMs = timestampAgeMs(value, now);
  if (ageMs === null) return "未知";
  const minutes = Math.floor(ageMs / 60000);
  if (minutes < 1) return "刚刚更新";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

export function setText(selector, value) {
  document.querySelectorAll(selector).forEach((node) => {
    countAnimations.delete(node);
    node.textContent = value;
  });
}

export function setHidden(selector, hidden) {
  document.querySelectorAll(selector).forEach((node) => {
    node.hidden = hidden;
  });
}

export function countUp(el, target) {
  if (!el) return;
  const to = Number(target) || 0;
  if (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    countAnimations.delete(el);
    el.textContent = String(to);
    return;
  }
  const animation = {};
  countAnimations.set(el, animation);
  const duration = 650;
  const start = performance.now();
  function step(now) {
    // A newer render may have replaced the count with an unknown/error state.
    if (countAnimations.get(el) !== animation) return;
    const p = Math.max(0, Math.min(1, (now - start) / duration));
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = String(Math.round(to * eased));
    if (p < 1) requestAnimationFrame(step);
    else countAnimations.delete(el);
  }
  requestAnimationFrame(step);
}

export function refreshClock() {
  setText("[data-now]", formatClock(new Date()));
}

export function debounce(fn, wait = 200) {
  let timer;
  return function debounced(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), wait);
  };
}
