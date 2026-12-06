import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";
// Every browser test runs in all three browsers.
export default defineConfig({
  ...base,
  use: {
    ...base.use,
    // In CI, a test's failed first try keeps a trace (steps, timings,
    // console, network), also when its retry passes. Without page snapshots
    // and screenshots it costs a green run nothing measurable; the failure's
    // error-context.md has the page as it was.
    trace: process.env.CI
      ? {
          mode: "retain-on-first-failure",
          snapshots: false,
          screenshots: false,
          sources: false,
        }
      : "off",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
});
