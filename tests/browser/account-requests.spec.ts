import { account as handle } from "../../cloudflare/account/index.js";
import { codeIn, site } from "../account-site.js";
import { test, expect } from "./test";

// The app's part of accounts (src/platform/account/) in each browser, with the
// server's own code answering: what the browser really sends is what the
// server takes. Everything else is in tests/account-requests.test.js.
test("a browser signs in, reads the account and signs out", async ({
  page,
}) => {
  const w = site();
  w.now = Date.now();
  const sent: Record<string, string>[] = [];
  await page.route("**/api/account**", async (route) => {
    const request = route.request();
    const headers = await request.allHeaders();
    sent.push(headers);
    for (const name of Object.keys(headers))
      if (name.startsWith(":")) delete headers[name];
    const answer = await handle(
      new Request(request.url(), {
        method: request.method(),
        headers,
        body: request.postData() ?? undefined,
      }),
      w.env,
      { waitUntil: (job: Promise<unknown>) => w.jobs.push(job) },
    );
    await route.fulfill({
      status: answer.status,
      headers: Object.fromEntries(answer.headers),
      body: await answer.text(),
    });
  });
  await page.goto("/");
  await page.evaluate(() => (document.cookie = "a=cookie"));
  const run = (name: string, ...given: unknown[]) =>
    page.evaluate(
      async ([name, given]) => {
        const path = "/src/platform/account/account.ts";
        return (await import(/* @vite-ignore */ path))[name](...given);
      },
      [name, given] as const,
    );
  await w.invite("ada@example.com");
  expect(await run("askForCode", "ada@example.com")).toEqual({
    is: "ok",
  });
  // The code is still awaited after the page was closed.
  await page.reload();
  const code = codeIn((await w.sent()).at(-1)?.text);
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
