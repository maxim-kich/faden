// The web app served the way Cloudflare serves it at writer.fdn.md: the built
// files under `wrangler dev` (Cloudflare's local preview, no account needed)
// with the committed wrangler.jsonc, public/_headers and cloudflare/worker.js.
// Each test serves its own copy of the build, so it can deploy a new version.
import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { writeServiceWorker } from "../../pwa/vite-plugin";
import { built, ensureBuilt, root } from "./built";
import { prepareStaging } from "../../scripts/staging.mjs";
import { verify } from "../../scripts/verify-deploy.mjs";

let dir = "";
let dist = "";
let wrangler: ChildProcess | undefined;
let origin = "";
let port = 0;

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

test.beforeAll(async () => {
  test.setTimeout(180000);
  await ensureBuilt();
});
test.beforeEach(async () => {
  test.setTimeout(90000);
  dir = await mkdtemp(path.join(os.tmpdir(), "faden-cloudflare-"));
  dist = path.join(dir, "dist");
  await cp(built, dist, { recursive: true });
  // The committed config, pointed at this copy. Comments and trailing
  // commas are taken out so it reads as JSON.
  const config = JSON.parse(
    (await readFile(path.join(root, "wrangler.jsonc"), "utf8"))
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,(\s*[}\]])/g, "$1"),
  );
  config.main = path.join(root, config.main);
  config.assets.directory = dist;
  delete config.$schema;
  await writeFile(path.join(dir, "wrangler.json"), JSON.stringify(config));
  port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  await startPreview();
});
test.afterEach(async () => {
  await stopPreview();
  await rm(dir, { recursive: true, force: true });
});

/** `wrangler dev` on this test's copy of the build. */
async function startPreview() {
  wrangler = spawn(
    process.execPath,
    [
      path.join(root, "node_modules/wrangler/bin/wrangler.js"),
      "dev",
      "--config",
      path.join(dir, "wrangler.json"),
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      String(await freePort()),
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: dir,
      stdio: "ignore",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
    },
  );
  await expect
    .poll(
      () =>
        fetch(origin + "/sw.js").then(
          (r) => r.status,
          () => 0,
        ),
      { timeout: 60000 },
    )
    .toBe(200);
}
async function stopPreview() {
  const running = wrangler;
  wrangler = undefined;
  if (!running || running.exitCode !== null) return;
  const exited = new Promise((done) => running.once("exit", done));
  running.kill();
  await exited;
}

/** Everything the page's Content-Security-Policy refuses, across reloads. */
async function watchPolicy(page: Page) {
  const refused: string[] = [];
  await page.exposeFunction("reportRefused", (what: string) =>
    refused.push(what),
  );
  await page.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (event) =>
      (window as any).reportRefused(
        `${event.effectiveDirective} ${event.blockedURI}`,
      ),
    ),
  );
  return refused;
}
async function firstVisit(page: Page) {
  await page.goto(origin + "/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, {
    timeout: 20000,
  });
}
async function type(page: Page, text: string) {
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(text);
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
}

test("the deploy check passes on the live build and on the staging build, as Cloudflare serves them", async () => {
  test.setTimeout(120000);
  const quiet = { log: () => {} };
  // The live build: every header public/_headers gives, none of staging's.
  const live = await verify(origin, { ...quiet, staging: false });
  expect(live.failed).toBe(0);
  // The staging build, served by its own environment in wrangler.jsonc.
  await stopPreview();
  const staged = path.join(dir, "dist-staging");
  prepareStaging(dist, staged);
  const config = JSON.parse(
    (await readFile(path.join(root, "wrangler.jsonc"), "utf8"))
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,(\s*[}\]])/g, "$1"),
  );
  const staging = { ...config, ...config.env.staging };
  delete staging.env;
  delete staging.$schema;
  staging.main = path.join(root, config.main);
  staging.assets = { ...staging.assets, directory: staged };
  await writeFile(path.join(dir, "wrangler.json"), JSON.stringify(staging));
  await startPreview();
  const lines: string[] = [];
  const result = await verify(origin, {
    staging: true,
    log: (line: string) => lines.push(line),
  });
  expect(result.failed, lines.join("\n")).toBe(0);
  // Staging's headers reach every page address, sw.js, the manifest and a
  // built file, with all of the live site's.
  expect(
    lines.filter((line) => line.includes("is sent as written")),
  ).toHaveLength(6);
  // Checked as the live site, it fails on its staging headers.
  expect((await verify(origin, { ...quiet, staging: false })).failed).toBe(6);
});

test("Cloudflare serves the app with its headers, keeps /api/* free, and works offline", async ({
  page,
  context,
  request,
}) => {
  // Caching: hashed files for a year, everything else checked on each load.
  const head = async (file: string, headers?: Record<string, string>) => {
    const response = await request.get(origin + file, {
      headers,
      maxRedirects: 0,
    });
    return { status: response.status(), ...response.headers() };
  };
  const chunk = (await readFile(path.join(dist, "index.html"), "utf8")).match(
    /\/assets\/[^"]+\.js/,
  )![0];
  const policy = (await head("/"))["content-security-policy"];
  expect(policy).toContain("default-src 'self'");
  expect(policy).toContain("frame-ancestors 'none'");
  for (const [file, type, cache] of [
    ["/", "text/html", "no-cache, no-transform"],
    ["/index.html", "text/html", "no-cache, no-transform"],
    ["/sw.js", "javascript", "no-cache"],
    ["/manifest.webmanifest", "application/manifest+json", "no-cache"],
    [chunk, "javascript", "public, max-age=31536000, immutable"],
  ]) {
    const got = await head(file);
    expect(got.status, file).toBe(200);
    expect(got["content-type"], file).toContain(type);
    expect(got["cache-control"], file).toBe(cache);
    expect(got["x-content-type-options"], file).toBe("nosniff");
    expect(got["referrer-policy"], file).toBe("no-referrer");
    expect(got["content-security-policy"], file).toBe(policy);
  }
  // Any address opens the app; a missing file is a 404, never the page.
  const page404 = await head("/some/where", { "Sec-Fetch-Mode": "navigate" });
  expect(page404.status).toBe(200);
  expect(page404["content-type"]).toContain("text/html");
  expect(page404["content-security-policy"]).toBe(policy);
  expect(page404["cache-control"]).toBe("no-cache, no-transform");
  for (const file of ["/assets/gone-0000.js", "/_headers"])
    expect((await head(file)).status, file).toBe(404);
  // /api/* is kept for later and answers plainly, even to a page.
  for (const [address, headers] of [
    ["/api", { "Sec-Fetch-Mode": "navigate" }],
    ["/api/status", {}],
    ["/api/sync/x", { "Sec-Fetch-Mode": "navigate", Accept: "text/html" }],
  ] as const) {
    const got = await head(address, headers);
    expect(got.status, address).toBe(404);
    expect(got["content-type"], address).toContain("application/json");
    expect(got["cache-control"], address).toBe("no-store");
  }

  const refused = await watchPolicy(page);
  // In the print frame: what it shows, styled by its own style sheet.
  await page.addInitScript(() => {
    window.print = () => {
      (window.top as any).printed = [
        document.body.innerText.includes("Written on Cloudflare.")
          ? "Written on Cloudflare."
          : document.body.innerText,
        getComputedStyle(document.body).fontFamily.split(",")[0],
      ];
    };
  });
  await firstVisit(page);
  await type(page, " Written on Cloudflare.");
  // With the offline worker in charge, /api/* still goes to Cloudflare.
  expect(
    await page.evaluate(() =>
      fetch("/api/status").then(async (r) => [r.status, await r.json()]),
    ),
  ).toEqual([404, { error: expect.stringContaining("Not available") }]);
  for (const address of ["/api", "/api/status"]) {
    await page.goto(origin + address);
    await expect(page.locator("body")).toContainText("Not available");
    await expect(page.locator(".tiptap")).toHaveCount(0);
  }

  // The editors, Settings and a PDF's print page work under the policy.
  await page.goto(origin + "/");
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  await expect(page.locator(".cm-content")).toContainText(
    "Written on Cloudflare.",
  );
  await page.getByRole("button", { name: "Visual editor" }).click();
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  // Export: a Word file, and the print page for a PDF (a frame of its own,
  // with its own styles; printing itself is left out).
  await page.locator(".tiptap").click();
  const openExport = async () => {
    await page.getByRole("button", { name: "File menu", exact: true }).click();
    await page.getByRole("menuitem", { name: "Export…" }).click();
    return page.getByRole("dialog", { name: "Export" });
  };
  let exporting = await openExport();
  const download = page.waitForEvent("download");
  await exporting.getByRole("button", { name: "Export", exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.docx$/);
  await expect(exporting).toHaveCount(0);
  exporting = await openExport();
  await exporting.getByText("PDF", { exact: true }).click();
  await exporting.getByRole("button", { name: "Print…" }).click();
  await expect(exporting).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as any).printed))
    .toEqual(["Written on Cloudflare.", "Literata"]);

  // Offline: no network at all.
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".tiptap")).toContainText("Written on Cloudflare.");
  await expect(page.getByText("Offline", { exact: true })).toBeVisible();
  // The policy holds: a script written into the page doesn't run, and is the
  // only thing refused all along.
  expect(
    await page.evaluate(() => {
      const script = document.createElement("script");
      script.textContent = "window.injected = true";
      document.body.append(script);
      return (window as any).injected ?? false;
    }),
  ).toBe(false);
  await expect.poll(() => refused).toEqual(["script-src-elem inline"]);
  await context.setOffline(false);
});

test("a new deploy on Cloudflare reaches an open app as the update button", async ({
  page,
}) => {
  await firstVisit(page);
  await type(page, " Kept across the update.");
  // Deploy a new version: a changed page, so a new sw.js. The preview is
  // stopped meanwhile, as a deploy switches all files at once (the preview's
  // own reload of changed files can serve the old ones for a moment).
  await stopPreview();
  const index = path.join(dist, "index.html");
  await writeFile(
    index,
    (await readFile(index, "utf8")).replace(
      "<head>",
      '<head><meta name="faden-build" content="next" />',
    ),
  );
  await writeServiceWorker(dist);
  await startPreview();
  await page.evaluate(() =>
    navigator.serviceWorker.getRegistration().then((r) => r!.update()),
  );
  await page
    .getByRole("button", { name: "Update to the new version" })
    .click({ timeout: 20000 });
  await expect(page.locator('meta[name="faden-build"]')).toHaveCount(1, {
    timeout: 20000,
  });
  await expect(page.locator(".tiptap")).toContainText(
    "Kept across the update.",
  );
});
