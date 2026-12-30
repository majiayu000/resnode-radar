export function isDisabledOrderLink(link) {
  // An inert element and its descendants cannot be activated by the customer.
  if (link.closest("[inert]")) return true;
  return link.hasAttribute("disabled") || link.classList.contains("disabled") ||
    link.getAttribute("aria-disabled")?.trim().toLowerCase() === "true";
}

// Only a plan-specific add-to-cart URL supplies a provider PID. Catalog
// positions are useful within a snapshot, but are not provider identifiers.
export function whmcsCheckout(card, baseUrl, sourceId, index) {
  let disabledPid = null;
  for (const link of card.querySelectorAll('a[href*="cart.php"]')) {
    // Deleted controls belong to an obsolete offer, even as fallback identities.
    if (link.closest("del") || link.closest("s")) continue;
    const url = URL.parse(link.getAttribute("href"), baseUrl);
    if (!url || !["http:", "https:"].includes(url.protocol) || !url.pathname.endsWith("/cart.php") ||
        url.searchParams.get("a") !== "add") continue;
    const pid = url.searchParams.get("pid");
    if (pid && /^\d+$/.test(pid)) {
      // A disabled control identifies the plan, but cannot establish orderability.
      if (isDisabledOrderLink(link)) {
        disabledPid ??= pid;
        continue;
      }
      return { id: `${sourceId}-pid-${pid}`, pid, orderUrl: url.href, orderText: link.text };
    }
  }
  const id = disabledPid === null ? `${sourceId}-idx-${index + 1}` : `${sourceId}-pid-${disabledPid}`;
  return { id, pid: disabledPid, orderUrl: null, orderText: null };
}
