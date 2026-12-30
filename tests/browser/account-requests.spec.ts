import { account as handle } from "../../cloudflare/account/index.js";
import { isSyncPath, sync } from "../../cloudflare/sync/index.js";
import { openR2 } from "../../server/r2.js";
import { codeIn, site } from "../account-site.js";
import { test, expect, type Page } from "./test";

// The app's part of accounts (src/platform/account/) in each browser, with the
// server's own code answering: what the browser really sends is what the
// server takes. Everything else is in tests/account-requests.test.js.
type Site = ReturnType<typeof site>;
/** The page's requests go to `w`. Gives their headers. */
async function reach(page: Page, w: Site) {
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
/** Calls a function of the app's account code. */
const call = (page: Page, name: string, ...given: unknown[]) =>
  page.evaluate(
    async ([name, given]) => {
      const path = "/src/platform/account/account.ts";
      return (await import(/* @vite-ignore */ path))[name](...given);
    },
    [name, given] as const,
  );
const lastCode = async (w: Site) => codeIn((await w.sent()).at(-1)?.text);

test("a browser signs in, reads the account and signs out", async ({
  page,
}) => {
  const w = site();
  w.now = Date.now();
  const sent = await reach(page, w);
  await page.goto("/");
  await page.evaluate(() => (document.cookie = "a=cookie"));
  const run = (name: string, ...given: unknown[]) => call(page, name, ...given);
  await w.invite("ada@example.com");
  expect(await run("askForCode", "ada@example.com")).toEqual({
    is: "ok",
  });
  // The code is still awaited after the page was closed.
  await page.reload();
  const code = await lastCode(w);
  expect(await run("enterCode", code)).toEqual({ is: "ok" });
  // Its first keys, with this browser's own cryptography.
  const keys = await page.evaluate(async () => {
    const path = "/src/platform/account/keys.ts";
    const { checkKeys, newRecoveryKey, openWithRecoveryKey } = await import(
      /* @vite-ignore */ path
    );
    const before = await checkKeys();
    const { code, save } = await newRecoveryKey();
    return [before, await save(), await openWithRecoveryKey(code)].map(
      (now) => now.keys,
    );
  });
  expect(keys).toEqual(["first", "ready", "ready"]);
  const { devices } = await run("listDevices");
  expect(devices).toHaveLength(1);
  expect(devices[0].name).toMatch(/^\w+, (Chrome|Firefox|Safari)$/);
  expect(await run("signOut")).toEqual({ is: "ok", told: true });
  expect(await w.rows("session")).toEqual([]);
  expect(sent.every((headers) => !headers.cookie)).toBe(true);
});

test("a second browser is added with the digits it shows", async ({
  page,
  browser,
}) => {
  const w = site();
  w.now = Date.now();
  const context = await browser.newContext();
  const other = await context.newPage();
  await w.invite("ada@example.com");
  for (const one of [page, other]) {
    await reach(one, w);
    await one.goto("/");
    await call(one, "askForCode", "ada@example.com");
    expect(await call(one, "enterCode", await lastCode(w))).toEqual({
      is: "ok",
    });
  }
  const begin = (one: Page, press: string) =>
    one.evaluate(async (press) => {
      const part = (name: string) =>
        import(/* @vite-ignore */ `/src/platform/account/${name}.ts`);
      if (press === "addAnotherDevice")
        await (await (await part("keys")).newRecoveryKey()).save();
      const shown: unknown[] = ((window as any).shown = []);
      (window as any).side = (await part("adding"))[press]((view: unknown) =>
        shown.push(view),
      );
    }, press);
  const shows = async (one: Page, is: string) => {
    const last = () => one.evaluate(() => (window as any).shown.at(-1));
    // Each device asks every two seconds.
    await expect
      .poll(async () => (await last())?.is, { timeout: 20_000 })
      .toBe(is);
    return last();
  };
  await begin(page, "addAnotherDevice");
  await begin(other, "addThisDevice");
  const { digits } = await shows(other, "digits");
  expect((await shows(page, "ready")).name).toMatch(/^\w+, \w+$/);
  await page.evaluate((digits) => (window as any).side.type(digits), digits);
  await shows(page, "added");
  await shows(other, "question");
  await other.evaluate(() => (window as any).side.yes());
  await shows(other, "added");
  const keys = await other.evaluate(async () => {
    const path = "/src/platform/account/keys.ts";
    return (await import(/* @vite-ignore */ path)).checkKeys();
  });
  expect(keys).toEqual({ is: "ok", keys: "ready", notice: null });
  await context.close();
});

test("a locked file goes to the server and comes back", async ({ page }) => {
  const w = site({
    FILES: openR2({ site: '{"site":"live","restored":0}' }),
  });
  w.now = Date.now();
  await reach(page, w);
  await page.goto("/");
  await w.invite("ada@example.com");
  await call(page, "askForCode", "ada@example.com");
  expect(await call(page, "enterCode", await lastCode(w))).toEqual({
    is: "ok",
  });
  const came = await page.evaluate(async () => {
    const part = (path: string) => import(/* @vite-ignore */ `/src/${path}.ts`);
    await (await (await part("platform/account/keys")).newRecoveryKey()).save();
    const { connection } = await part("platform/account/connection");
    const { fetchItem, saveUnit } = await part("platform/sync/requests");
    const items = await part("core/sync/items");
    const { connection: by } = await connection();
    // More than a browser sends in one piece, and not to be packed away.
    const text = Array.from({ length: 300_000 }, () =>
      String.fromCharCode(0x4e00 + Math.random() * 20_000),
    ).join("");
    const unit = {
      kind: "file",
      file: { id: "a", title: "Night", markdown: text, sends: ["one"] },
    };
    const id = await items.serverId(by.key, unit);
    const key = await items.newItemKey(by.key, id);
    const save = { base: 0, restored: 0, key };
    const saved = await saveUnit(by, unit, save);
    const got = await fetchItem(by, id, 0);
    const opened = await items.openUnit(by.key, id, got);
    by.end();
    return {
      saved: saved.is,
      size: got.locked.length,
      same: JSON.stringify(opened) === JSON.stringify(unit),
    };
  });
  expect(came).toMatchObject({ saved: "ok", same: true });
  expect(came.size).toBeGreaterThan(400_000);
});
