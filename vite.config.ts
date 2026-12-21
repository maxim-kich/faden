import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { serviceWorker } from "./pwa/vite-plugin";
import { buildInfo } from "./scripts/web-version.mjs";
import { licenses } from "./scripts/licenses.mjs";
import { lookLayer } from "./scripts/look-layer.mjs";
// The browser tests' server (playwright.config.ts) neither watches files nor
// hot-reloads: Tailwind counts every file in the checkout as a source, so
// saving any of them (a test, the README) during a check would reload every
// page under test and fail whatever was running.
const testServer = process.env.FADEN_TEST_SERVER === "1";
// The web app's version and commit (scripts/web-version.mjs). Settings
// shows the version; the page names both, for npm run deploy and
// deploy:verify.
const { version, commit } = buildInfo();
export default defineConfig({
  // Feature flags turned on or off for this build: src/flags.ts. Read from
  // the environment only, never from a .env file.
  define: {
    __FADEN_FLAGS__: JSON.stringify(process.env.FADEN_FLAGS ?? ""),
    __WEB_VERSION__: JSON.stringify(version),
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "web-version",
      transformIndexHtml: () =>
        Object.entries({ version, commit }).map(([name, content]) => ({
          tag: "meta",
          attrs: { name, content },
          injectTo: "head" as const,
        })),
    },
    // /licenses.txt, from THIRD_PARTY_NOTICES.md; a build fails when what it
    // bundles differs from that list (npm run licenses).
    licenses(),
    serviceWorker(),
  ],
  // The look goes below a writer's custom CSS.
  css: { postcss: { plugins: [lookLayer()] } },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    proxy: { "/api": "http://127.0.0.1:3001" },
    ...(testServer && { hmr: false, watch: null }),
  },
});
