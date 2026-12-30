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
  // A cached document resumes without running this script a second time.
  addEventListener("pageshow", ({ persisted }) => {
    if (persisted) applyTheme();
  });
})();
