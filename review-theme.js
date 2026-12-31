(() => {
  function applyTheme() {
    let theme;
    try {
      theme = localStorage.getItem("fff-ui-theme");
    } catch {
      // Storage may be unavailable even when the system preference is readable.
    }
    if (theme !== "light" && theme !== "dark") {
      theme = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark" : "light";
    }
    document.documentElement.setAttribute("data-theme", theme);
  }
  applyTheme();
  // The dashboard can change the saved theme in another tab while this page stays open.
  addEventListener("storage", (event) => {
    if (event.key !== "fff-ui-theme" && event.key !== null) return;
    try {
      if (event.storageArea !== localStorage) return;
    } catch {
      return;
    }
    applyTheme();
  });
  // Follow OS appearance changes only when there is no explicit saved override.
  if (typeof matchMedia === "function") {
    const preference = matchMedia("(prefers-color-scheme: dark)");
    preference.addEventListener?.("change", applyTheme);
  }
  // A cached document resumes without running this script a second time.
  addEventListener("pageshow", ({ persisted }) => {
    if (persisted) applyTheme();
  });
})();
