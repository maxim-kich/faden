// Runs before the page is first painted, so someone who uses dark mode never
// sees a light page first. Everyone else starts in light, whatever their
// system uses. The app applies the full theme as soon as it has loaded
// (src/applyAppearance.ts). A file of its own, not in the page, because the
// Content-Security-Policy allows no inline scripts.
(() => {
  let dark = false;
  try {
    // Named before the rename to Faden and kept on purpose, as in
    // src/applyAppearance.ts.
    const saved = localStorage.getItem("margin.appearance.v1");
    if (saved) {
      const mode = JSON.parse(saved)?.settings?.mode;
      dark =
        mode === "dark" ||
        (mode !== "light" &&
          matchMedia("(prefers-color-scheme: dark)").matches);
    }
    // The desktop app's first start since its writing moved to this page's
    // storage: it reads the mode from the files it saved before.
    else dark = window.fadenDesktop?.startDark === true;
  } catch {
    // Without storage, or with a damaged look: light, until the app loads.
  }
  if (dark) document.documentElement.classList.add("dark");
})();
