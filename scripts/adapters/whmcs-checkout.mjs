// Only a plan-specific add-to-cart URL supplies a provider PID. Catalog
// positions are useful within a snapshot, but are not provider identifiers.
export function whmcsCheckout(card, baseUrl, sourceId, index) {
  for (const link of card.querySelectorAll('a[href*="cart.php"]')) {
    const url = URL.parse(link.getAttribute("href"), baseUrl);
    if (!url || !["http:", "https:"].includes(url.protocol) || !url.pathname.endsWith("/cart.php") ||
        url.searchParams.get("a") !== "add") continue;
    const pid = url.searchParams.get("pid");
    if (pid && /^\d+$/.test(pid)) {
      return { id: `${sourceId}-pid-${pid}`, pid, orderUrl: url.href, orderText: link.text };
    }
  }
  return { id: `${sourceId}-idx-${index + 1}`, pid: null, orderUrl: null, orderText: null };
}
