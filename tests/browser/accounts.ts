// The account server for the browser tests: the server's own code
// (cloudflare/account/) on SQLite, asked by a page as if it were there.
import { account as handle } from "../../cloudflare/account/index.js";
import { isSyncPath, sync } from "../../cloudflare/sync/index.js";
import { codeIn, site } from "../account-site.js";
import { FLAGS_KEY } from "../../src/flags";
import { expect, test, type Browser, type Page } from "./test";

export type Site = ReturnType<typeof site>;
/** The page's requests go to `w`. Gives their headers. */
export async function reach(page: Page, w: Site) {
  const sent: Record<string, string>[] = [];
  await page.route(/\/api\/(account|sync)/, async (route) => {
    const request = route.request();
    const headers = await request.allHeaders();
    sent.push(headers);
    for (const name of Object.keys(headers))
      if (name.startsWith(":")) delete headers[name];
    const body = request.postDataBuffer();
    // Not every browser tells this one here; each sends it.
    if (body) headers["content-length"] = String(body.length);
    const isSync = isSyncPath(new URL(request.url()).pathname);
    const answer = await (isSync ? sync : handle)(
      new Request(request.url(), {
        method: request.method(),
        headers,
        body: body ? new Uint8Array(body) : undefined,
      }),
      w.env,
      { waitUntil: (job: Promise<unknown>) => w.jobs.push(job) },
    );
    await route.fulfill({
      status: answer.status,
      headers: Object.fromEntries(answer.headers),
      body: Buffer.from(await answer.arrayBuffer()),
    });
  });
  return sent;
}
/** The code in the last email. */
export const lastCode = async (w: Site) =>
  codeIn((await w.sent()).at(-1)?.text);

// ---- On the screen ----

export const ADA = "ada@example.org";
export const account = (page: Page) =>
  page.locator(".sidebar-footer .account-button");
export const dialog = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });
export const press = (page: Page, window: string, button: string) =>
  dialog(page, window)
    .getByRole("button", { name: button, exact: true })
    .click();
/** Until what just came can have been read. Counted by the page's own clock,
 *  as the app does: on a machine that stands still, a pause here may be over
 *  sooner than there. */
export const readIt = (page: Page) =>
  page.evaluate(() => new Promise<void>((done) => setTimeout(done, 1000)));
/** `press`, once the button was there long enough to be read: a press before
 *  that doesn't count in every window. */
export async function pressRead(page: Page, window: string, button: string) {
  await expect(
    dialog(page, window).getByRole("button", { name: button, exact: true }),
  ).toBeVisible({ timeout: 20_000 });
  await readIt(page);
  await press(page, window, button);
}
/** Clicks that come too soon, as a window with `title` comes: the second one of
 *  a double click, and an Enter that is still held, for 300 ms. In the page
 *  itself, because a click from here may take longer than reading does. On a
 *  busy machine it may stand still for that long too: then there are no more.
 *  Gives what waits until they were made. */
export async function tooSoon(page: Page, title: string) {
  await page.evaluate((title) => {
    const its = window as { over?: boolean };
    its.over = false;
    let since = 0;
    const click = () => {
      const buttons = [...document.querySelectorAll('[role="dialog"]')]
        .find((window) => window.textContent?.startsWith(title))
        ?.querySelectorAll<HTMLElement>(".panel-footer button");
      if (!buttons?.length) return;
      since ||= performance.now();
      [...buttons].at(-1)!.click();
      (document.activeElement as HTMLElement).click();
    };
    const again = () => {
      if (performance.now() - since > 300) return void (its.over = true);
      click();
      requestAnimationFrame(again);
    };
    // The first ones at once, before anything else can happen.
    const coming = new MutationObserver(() => {
      click();
      if (!since) return;
      coming.disconnect();
      requestAnimationFrame(again);
    });
    coming.observe(document, { childList: true, subtree: true });
  }, title);
  return () =>
    expect
      .poll(() => page.evaluate(() => (window as { over?: boolean }).over), {
        timeout: 20_000,
      })
      .toBe(true);
}
export async function open(page: Page, address = "/") {
  await page.goto(address);
  await expect(page.locator(".tiptap")).toBeVisible();
}
/** A site that ADA is invited to, and the page's way to it. */
export async function invited(page: Page, w = site()) {
  w.now = Date.now();
  await w.invite(ADA);
  const asked: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/")) asked.push(pathname);
  });
  await reach(page, w);
  return { w, asked };
}
export async function signIn(page: Page, w: Site, address = ADA) {
  await open(page, `/#sign-in=${encodeURIComponent(address)}`);
  await dialog(page, "Sign in")
    .getByRole("button", { name: "Send code" })
    .click();
  const code = dialog(page, "Check your email");
  await expect(code).toBeVisible();
  await code.getByLabel("Code").fill((await lastCode(w))!);
  await code.getByRole("button", { name: "Sign in" }).click();
  await expect(code).toHaveCount(0);
}
/** Settings on the account, from the menu. */
export async function openSettings(page: Page) {
  await account(page).click();
  await page.getByRole("menuitem", { name: "Account", exact: true }).click();
  await expect(page.locator(".account-settings")).toBeVisible();
}
export async function closeSettings(page: Page) {
  // A window over it hides it from this.
  await expect(dialog(page, "Settings")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}
/** The list of devices, which opens over Settings. */
export async function openDevices(page: Page) {
  await openSettings(page);
  await press(page, "Settings", "Show devices");
}
/** An account without keys is asked to make its first ones: not now. */
export async function notNow(page: Page) {
  await dialog(page, "Locked before it leaves")
    .getByRole("button", { name: "Not now" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}
export async function signInLater(page: Page, w: Site) {
  await signIn(page, w);
  await notNow(page);
}
/** Another device of ADA's, signed in, with nothing made there. */
export async function another(browser: Browser, w: Site) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
  });
  const page = await context.newPage();
  await page.addInitScript(
    ([key]) => localStorage.setItem(key, "accounts"),
    [FLAGS_KEY],
  );
  await reach(page, w);
  await signIn(page, w);
  return page;
}
/** What the app's own code does: makes a recovery key and gives its code, opens
 *  the keys with one, or asks how they stand. */
export const keysCall = (
  page: Page,
  what: "make" | "open" | "check",
  code = "",
) =>
  page.evaluate(
    async ([what, code]) => {
      const path = "/src/platform/account/keys.ts";
      const keys = await import(/* @vite-ignore */ path);
      if (what === "open") return keys.openWithRecoveryKey(code);
      if (what === "check") return keys.checkKeys();
      const made = await keys.newRecoveryKey();
      await made.save();
      return made.code;
    },
    [what, code],
  );
/** What the writer wasn't told yet, as it is kept. */
export const notice = (page: Page) =>
  page.evaluate(async () => {
    const path = "/src/platform/account/who.ts";
    const { whoIsHere } = await import(/* @vite-ignore */ path);
    return (await whoIsHere()).who.notice;
  });
/** Until the page has asked for nothing for a while. */
export async function quiet(page: Page) {
  let last = Date.now();
  const heard = () => void (last = Date.now());
  page.on("request", heard);
  await expect
    .poll(() => Date.now() - last, { timeout: 20_000 })
    .toBeGreaterThan(1500);
  page.off("request", heard);
}
/** The groups of the key as it stands there; `make`: from "Why" on. */
export async function showKey(
  page: Page,
  make = true,
  window = "Your recovery key",
) {
  if (make) await press(page, "Locked before it leaves", "Show my key");
  const key = dialog(page, window).getByRole("group", {
    name: "Recovery key",
  });
  await expect(key).toHaveText(/^([0-9A-Z]{4} ?){7}$/);
  // Not `allTextContents` of its parts: that crashes Playwright's Firefox.
  return (await key.textContent())!.trim().split(" ");
}
export async function typeLast(page: Page, group: string) {
  await dialog(page, "Type the last group")
    .getByLabel("Last group")
    .fill(group);
  await page.keyboard.press("Enter");
}
/** A tab that can stop hearing of the others for a while, as if it slept. To be
 *  called before the page opens. */
export async function sleeper(page: Page) {
  await page.addInitScript(() => {
    const own = Object.getOwnPropertyDescriptor(
      BroadcastChannel.prototype,
      "onmessage",
    )!;
    Object.defineProperty(BroadcastChannel.prototype, "onmessage", {
      set(hear: (event: MessageEvent) => void) {
        own.set!.call(this, (event: MessageEvent) => {
          const { missed } = window as { missed?: (() => void)[] };
          if (missed) missed.push(() => hear(event));
          else hear(event);
        });
      },
    });
  });
  return {
    sleep: () =>
      page.evaluate(() => void ((window as { missed?: unknown }).missed = [])),
    wake: () =>
      page.evaluate(() => {
        const its = window as { missed?: (() => void)[] };
        const { missed } = its;
        delete its.missed;
        missed!.forEach((hear) => hear());
      }),
  };
}
