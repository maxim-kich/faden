import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";
// Every browser test runs in all three browsers.
export default defineConfig({
  ...base,
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
});
