import { site } from "../account-site.js";
import { lastCode, reach, type Site } from "./accounts";
import { FLAGS_KEY } from "../../src/flags";
import { defaultAppearance } from "../../src/appearance";
import { startEmpty, test, expect, type Page } from "./test";

// Signing in and out on the screen, with the server's own code answering.
const ADA = "ada@example.org";
const EVE = "eve@example.org";
const account = (page: Page) => page.locator(".sidebar-footer .account-button");
const dialog = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });
async function open(page: Page, address = "/") {
  await page.goto(address);
  await expect(page.locator(".tiptap")).toBeVisible();
}
/** A site that ADA is invited to, and the page's way to it. */
async function invited(page: Page) {
  const w = site();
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
async function signIn(page: Page, w: Site) {
  await open(page, `/#sign-in=${encodeURIComponent(ADA)}`);
  await dialog(page, "Sign in")
    .getByRole("button", { name: "Send code" })
    .click();
  const code = dialog(page, "Check your email");
  await expect(code).toBeVisible();
  await code.getByLabel("Code").fill((await lastCode(w))!);
  await code.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}
const joined = (page: Page) =>
  page.addInitScript(() =>
    localStorage.setItem(
      "faden.waitlist",
      JSON.stringify({
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@example.org",
        status: "confirmed",
      }),
    ),
  );
const databases = (page: Page) =>
  page.evaluate(async () =>
    (await indexedDB.databases()).map(({ name }) => name),
  );
const wrongOf = (code: string) =>
  String((Number(code) + 1) % 1e8).padStart(8, "0");

test("with accounts off nothing of them is there: no way in, no request, no database", async ({
  page,
}) => {
  const { asked } = await invited(page);
  await open(page, "/#sign-in=ada%40example.org");
  await account(page).click();
  const waitlist = dialog(page, "Accounts are coming");
  await expect(waitlist).toBeVisible();
  await expect(waitlist.getByRole("button", { name: "Sign in" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("dialog")).toHaveCount(1);
  expect(new URL(page.url()).hash).toBe("#sign-in=ada%40example.org");
  expect(asked).toEqual([]);
  expect(await databases(page)).not.toContain("faden-account");
  expect(await page.evaluate(() => localStorage.getItem("faden.account"))).toBe(
    null,
  );
});

test("with accounts off, somebody on the waitlist finds no way to sign in", async ({
  page,
}) => {
  await joined(page);
  await open(page);
  await account(page).click();
  await expect(page.getByRole("menu")).toContainText("You’re on the waitlist");
  await expect(page.getByRole("menuitem")).toHaveCount(0);
});

test.describe("with accounts on", () => {
  test.use({ flags: "accounts" });

  test("signing in from the waitlist's window with the keyboard, a wrong code first, and signing out", async ({
    page,
  }) => {
    const { w, asked } = await invited(page);
    await open(page);
    // Until somebody wants to sign in, nothing is asked or made.
    expect(await databases(page)).not.toContain("faden-account");
    await account(page).press("Enter");
    const way = dialog(page, "Accounts are coming").getByRole("button", {
      name: "Sign in",
    });
    await way.press("Enter");
    const address = dialog(page, "Sign in");
    const email = address.getByLabel("Email");
    await expect(email).toBeFocused();
    // Not under it either, where a role doesn't find it.
    await expect(page.locator(".dialog-panel")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(".dialog-panel")).toHaveCount(0);
    await account(page).press("Enter");
    await way.press("Enter");
    await email.press("Enter");
    await expect(address.getByRole("alert")).toHaveText(
      "Add your email address.",
    );
    await email.fill("ada@example");
    await email.press("Enter");
    await expect(address.getByRole("alert")).toHaveText(
      "That email address doesn’t look complete.",
    );
    expect(asked).toEqual([]);
    await email.fill(ADA);
    await email.press("Enter");

    const code = dialog(page, "Check your email");
    await expect(code).toContainText(
      `If ${ADA} has an account or an invitation, a code is on its way. It works for 10 minutes.`,
    );
    const field = code.getByLabel("Code");
    await expect(field).toBeFocused();
    const right = (await lastCode(w))!;
    await page.keyboard.type("4821");
    await field.press("Enter");
    await expect(code.getByRole("alert")).toHaveText("The code has 8 digits.");
    await field.fill("");
    await page.keyboard.type(wrongOf(right));
    await expect(field).toHaveValue(/^\d{4} \d{4}$/);
    await field.press("Enter");
    await expect(code.getByRole("alert")).toHaveText(
      "That isn’t the code. 4 tries left.",
    );

    // The page is closed to look at the email: the code is still awaited.
    await page.reload();
    await account(page).click();
    await way.click();
    await expect(code).toContainText(ADA);
    await field.fill(`${right.slice(0, 4)}-${right.slice(4)}`);
    await field.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(account(page)).toHaveText("Aada");
    await expect(account(page)).toBeFocused();

    await page.reload();
    await expect(account(page)).toHaveText("Aada");
    await account(page).press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu).toContainText(ADA);
    await menu.getByRole("menuitem", { name: "Sign out" }).press("Enter");
    await expect(menu).toHaveCount(0);
    await expect(account(page)).toHaveText("Join waitlist");
    await expect(account(page)).toBeFocused();
    await expect.poll(() => w.rows("session")).toEqual([]);
    expect(
      await page.evaluate(() => localStorage.getItem("faden.account")),
    ).toBe(null);
  });

  test("an invitation's link only fills in the field, and does nothing for somebody signed in", async ({
    page,
    baseURL,
  }) => {
    const { w, asked } = await invited(page);
    await open(page, "/?a=b#sign-in=ada%40example.org");
    const address = dialog(page, "Sign in");
    await expect(address.getByLabel("Email")).toHaveValue(ADA);
    const { search, hash } = new URL(page.url());
    expect([search, hash]).toEqual(["?a=b", ""]);
    expect(asked).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(address).toHaveCount(0);

    // While Faden is open, and with something that is no address.
    await page.evaluate(() => (location.hash = "#sign-in=%3Cb%3E%20Ada"));
    await expect(address.getByLabel("Email")).toHaveValue("");
    await page.keyboard.press("Escape");
    // An address that begins with two slashes.
    await page.goto(`${baseURL}//x/?a=b#sign-in=${ADA}`);
    await expect(address.getByLabel("Email")).toHaveValue(ADA);
    expect(page.url()).toBe(`${baseURL}//x/?a=b`);
    await address.getByRole("button", { name: "Send code" }).click();
    await expect(dialog(page, "Check your email")).toContainText(ADA);
    await page.keyboard.press("Escape");
    // For another address than the one whose code is awaited.
    await page.evaluate(() => (location.hash = "#sign-in=eve@example.org"));
    await expect(address.getByLabel("Email")).toHaveValue(EVE);
    await page.keyboard.press("Escape");
    await page.evaluate(() => (location.hash = "#sign-in=ada@example.org"));
    await dialog(page, "Check your email")
      .getByRole("button", { name: "Use another address" })
      .click();
    await page.keyboard.press("Escape");

    await signIn(page, w);
    await expect(account(page)).toHaveText("Aada");
    await open(page, "/?again#sign-in=eve%40example.org");
    await expect(account(page)).toHaveText("Aada");
    await expect.poll(() => new URL(page.url()).hash).toBe("");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await w.rows("session")).toHaveLength(1);
  });

  test("a code that is over, another address, and no more codes for now", async ({
    page,
  }) => {
    const { w } = await invited(page);
    await open(page, `/#sign-in=${ADA}`);
    const address = dialog(page, "Sign in");
    await address.getByRole("button", { name: "Send code" }).click();
    const code = dialog(page, "Check your email");
    const field = code.getByLabel("Code");
    const send = code.getByRole("button", { name: "Send a new code" });
    const enter = code.getByRole("button", { name: "Sign in" });
    await expect(field).toBeFocused();
    const wrong = wrongOf((await lastCode(w))!);
    await field.fill(wrong);
    for (const left of ["4 tries", "3 tries", "2 tries", "1 try"]) {
      await enter.click();
      await expect(code.getByRole("alert")).toHaveText(
        `That isn’t the code. ${left} left.`,
      );
    }
    await enter.click();
    await expect(code.getByRole("alert")).toHaveText(
      "This code no longer works. Ask for a new one.",
    );
    await expect(code).not.toContainText("on its way");
    await expect(enter).toHaveCount(0);
    await send.click();
    await expect(field).toHaveValue("");
    await expect(code).toContainText("on its way");
    for (let i = 0; i < 3; i++) {
      await field.fill("1");
      await send.click();
      await expect(field).toHaveValue("");
    }
    // The sixth is one too many. The fifth still works.
    const fifth = (await lastCode(w))!;
    await send.click();
    await expect(code.getByRole("alert")).toHaveText(
      "No more codes for now. Try again in about 90 minutes.",
    );
    await field.fill(fifth);

    await code.getByRole("button", { name: "Use another address" }).click();
    await expect(address.getByLabel("Email")).toHaveValue(ADA);
    await expect(address.getByRole("alert")).toHaveCount(0);
    await address.getByRole("button", { name: "Send code" }).click();
    await expect(address.getByRole("alert")).toHaveText(
      "No more codes for now. Try again in about 90 minutes.",
    );
  });

  test("no connection, and a server that isn't there, are told and can be tried again", async ({
    page,
  }) => {
    const { w } = await invited(page);
    const all = "**/api/account/**";
    await page.route(all, (route) => route.abort());
    await open(page, `/#sign-in=${ADA}`);
    const address = dialog(page, "Sign in");
    const send = address.getByRole("button", { name: "Send code" });
    await send.click();
    await expect(address.getByRole("alert")).toHaveText(
      "We can’t reach our server. Try again when you’re online.",
    );
    await page.unroute(all);
    await page.route(all, (route) =>
      route.fulfill({ contentType: "text/html", body: "<p>Hotel" }),
    );
    await send.click();
    await expect(address.getByRole("alert")).toHaveText(
      "That didn’t work. Try again later.",
    );
    await page.unroute(all);
    await send.click();
    await expect(dialog(page, "Check your email")).toBeVisible();
    expect(await lastCode(w)).toMatch(/^\d{8}$/);
  });

  test("a device the server signed out says so and signs in again", async ({
    page,
  }) => {
    const { w } = await invited(page);
    await signIn(page, w);
    await w.db.prepare("DELETE FROM session").run();
    // Nothing on the screen asks the server by itself yet.
    await page.evaluate(async () => {
      const path = "/src/platform/account/account.ts";
      await (await import(/* @vite-ignore */ path)).listDevices();
    });
    await expect(account(page)).toHaveText("AadaSigned out");
    await account(page).click();
    const menu = page.getByRole("menu");
    await expect(menu).toContainText("Sign in again to go on.");
    await menu.getByRole("menuitem", { name: "Sign in again" }).click();
    const address = dialog(page, "Sign in");
    await expect(address.getByLabel("Email")).toHaveValue(ADA);
    await address.getByRole("button", { name: "Send code" }).click();
    const code = dialog(page, "Check your email");
    await expect(code).toBeVisible();
    await code.getByLabel("Code").fill((await lastCode(w))!);
    await code.getByRole("button", { name: "Sign in" }).click();
    await expect(account(page)).toHaveText("Aada");
    await expect(account(page)).toBeFocused();
  });

  test("another tab shows who signed in, and that they signed out", async ({
    page,
    context,
  }) => {
    const { w } = await invited(page);
    const other = await context.newPage();
    await reach(other, w);
    await other.addInitScript(
      ([key]) => localStorage.setItem(key, "accounts"),
      [FLAGS_KEY],
    );
    await open(page);
    // Its window goes too: it has nothing left to do.
    await open(other, `/#sign-in=${ADA}`);
    await expect(dialog(other, "Sign in")).toBeVisible();
    await page.evaluate(() => (location.hash = "#sign-in=ada@example.org"));
    await dialog(page, "Sign in")
      .getByRole("button", { name: "Send code" })
      .click();
    const code = dialog(page, "Check your email");
    await expect(code).toBeVisible();
    await code.getByLabel("Code").fill((await lastCode(w))!);
    await code.getByRole("button", { name: "Sign in" }).click();
    await expect(account(page)).toHaveText("Aada");
    await expect(dialog(other, "Sign in")).toHaveCount(0);
    await expect(account(other)).toHaveText("Aada");
    await account(other).click();
    await other.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(account(page)).toHaveText("Join waitlist");
  });

  test("two tabs, two addresses: neither sends the other's", async ({
    page,
    context,
  }) => {
    const { w } = await invited(page);
    await w.invite(EVE);
    const other = await context.newPage();
    await reach(other, w);
    await other.addInitScript(
      ([key]) => localStorage.setItem(key, "accounts"),
      [FLAGS_KEY],
    );
    const ask = async (tab: Page, address: string) => {
      await open(tab, `/#sign-in=${address}`);
      await dialog(tab, "Sign in")
        .getByRole("button", { name: "Send code" })
        .click();
      await expect(dialog(tab, "Check your email")).toContainText(address);
    };
    await ask(page, ADA);
    await dialog(page, "Check your email").getByLabel("Code").fill("1234");
    await ask(other, EVE);
    // Ada's code isn't awaited any more: back to her address.
    const address = dialog(page, "Sign in");
    await expect(address.getByLabel("Email")).toHaveValue(ADA);
    await expect(address.getByRole("alert")).toHaveCount(0);

    // And if this tab wasn't told, it finds out before anything is sent.
    await page.evaluate(() => {
      BroadcastChannel.prototype.postMessage = () => {};
    });
    await address.getByRole("button", { name: "Send code" }).click();
    await expect(dialog(page, "Check your email")).toContainText(ADA);
    const sent: string[] = [];
    other.on("request", (request) => {
      if (request.url().endsWith("/sign-in")) sent.push(request.url());
    });
    const eves = dialog(other, "Check your email");
    await eves.getByLabel("Code").fill("12345678");
    await eves.getByRole("button", { name: "Sign in" }).click();
    await expect(dialog(other, "Sign in").getByLabel("Email")).toHaveValue(EVE);
    expect(sent).toEqual([]);
    // Ada's tries are all there.
    await dialog(page, "Check your email")
      .getByLabel("Code")
      .fill((await lastCode(w))!);
    await page.keyboard.press("Enter");
    await expect(account(page)).toHaveText("Aada");
  });

  test("two tabs, one address: the code asked for last signs in, also if it was typed before", async ({
    page,
    context,
  }) => {
    const { w } = await invited(page);
    const other = await context.newPage();
    await reach(other, w);
    await other.addInitScript(
      ([key]) => localStorage.setItem(key, "accounts"),
      [FLAGS_KEY],
    );
    await open(page, `/#sign-in=${ADA}`);
    await dialog(page, "Sign in")
      .getByRole("button", { name: "Send code" })
      .click();
    const here = dialog(page, "Check your email");
    await here.getByLabel("Code").fill("1234");
    await open(other, `/#sign-in=${ADA}`);
    const there = dialog(other, "Check your email");
    const again = there.getByRole("button", { name: "Send a new code" });
    const field = there.getByLabel("Code");
    await field.fill("1");
    await again.click();
    await expect(field).toHaveValue("");
    // This tab isn't told of the next one.
    await other.evaluate(() => {
      BroadcastChannel.prototype.postMessage = () => {};
    });
    await field.fill("1");
    await again.click();
    await expect(field).toHaveValue("");
    await expect(here.getByLabel("Code")).toHaveValue("1234");
    await here.getByLabel("Code").fill((await lastCode(w))!);
    await here.getByRole("button", { name: "Sign in" }).click();
    await expect(here).toHaveCount(0);
    await expect(account(page)).toHaveText("Aada");
    expect(await w.rows("session")).toHaveLength(1);
  });

  test("the menu can't be loaded: the button stays, says so, and tries again", async ({
    page,
  }) => {
    const { w } = await invited(page);
    await signIn(page, w);
    const file = /\/AccountMenu\b/;
    await page.route(file, (route) => route.abort());
    await page.reload();
    await expect(account(page)).toHaveText("Aada");
    await account(page).click();
    const message = page.getByText(
      "The account menu couldn’t be opened. Check your connection and try again.",
    );
    await expect(message).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.getByRole("button", { name: "Dismiss message" }).click();
    await page.unroute(file);
    await account(page).click();
    await expect(page.getByRole("menu")).toContainText(ADA);
  });

  test("another address, and the browser can't forget the code: that is said", async ({
    page,
  }) => {
    await invited(page);
    await open(page, `/#sign-in=${ADA}`);
    await dialog(page, "Sign in")
      .getByRole("button", { name: "Send code" })
      .click();
    const code = dialog(page, "Check your email");
    await expect(code).toBeVisible();
    await page.evaluate(() => {
      const own = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = () => {
        IDBObjectStore.prototype.delete = own;
        throw new DOMException("Full.", "QuotaExceededError");
      };
    });
    const other = code.getByRole("button", { name: "Use another address" });
    await other.click();
    await expect(code.getByRole("alert")).toHaveText(
      "This browser can’t keep you signed in. It may be a private window.",
    );
    await other.click();
    await expect(dialog(page, "Sign in").getByLabel("Email")).toHaveValue(ADA);
  });

  test("what is kept here can't be read: that is said, and it stays", async ({
    page,
  }) => {
    const { w, asked } = await invited(page);
    await signIn(page, w);
    const kept = (change: boolean) =>
      page.evaluate(
        (change) =>
          new Promise<unknown>((done) => {
            const opening = indexedDB.open("faden-account");
            opening.onsuccess = () => {
              const db = opening.result;
              const tx = db.transaction("kept", "readwrite");
              const store = tx.objectStore("kept");
              if (change) store.put({ format: 1, email: 3 }, "session");
              const all = store.getAll();
              tx.oncomplete = () => {
                db.close();
                done(all.result);
              };
            };
          }),
        change,
      );
    const damaged = await kept(true);
    await page.reload();
    await expect(account(page)).toHaveText("Join waitlist");
    asked.length = 0;
    await page.evaluate(() => (location.hash = "#sign-in=ada@example.org"));
    const address = dialog(page, "Sign in");
    await address.getByRole("button", { name: "Send code" }).click();
    await expect(address.getByRole("alert")).toHaveText(
      "Your sign-in on this device can’t be read.",
    );
    expect(asked).toEqual([]);
    expect(await kept(false)).toEqual(damaged);
  });

  test("pressed twice, and a late answer once the window is open again", async ({
    page,
  }) => {
    const { w, asked } = await invited(page);
    const all = "**/api/account/**";
    const held: (() => void)[] = [];
    let hold = true;
    await page.route(all, async (route) => {
      if (hold) await new Promise<void>((go) => held.push(go));
      await route.fallback();
    });
    await open(page, `/#sign-in=${ADA}`);
    const address = dialog(page, "Sign in");
    await address.getByRole("button", { name: "Send code" }).dblclick();
    await expect.poll(() => held.length).toBe(1);
    // Closed and opened again before the server has answered.
    await page.keyboard.press("Escape");
    await expect(address).toHaveCount(0);
    await page.evaluate(() => (location.hash = "#sign-in=ada@example.org"));
    const code = dialog(page, "Check your email");
    await expect(code).toBeVisible();
    hold = false;
    held.shift()!();
    await expect.poll(() => lastCode(w)).toMatch(/^\d{8}$/);
    expect(asked).toEqual(["/api/account/code"]);
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const path = "/src/platform/account/who.ts";
          const { whoIsHere } = await import(/* @vite-ignore */ path);
          return (await whoIsHere()).awaited.attempt;
        }),
      )
      .toMatch(/^[0-9a-f]{64}$/);
    hold = true;
    await code.getByLabel("Code").fill((await lastCode(w))!);
    await code.getByRole("button", { name: "Sign in" }).dblclick();
    await expect.poll(() => held.length).toBe(1);
    await page.keyboard.press("Escape");
    await expect(code).toHaveCount(0);
    hold = false;
    held.shift()!();
    await expect(account(page)).toHaveText("Aada");
    expect(asked).toEqual(["/api/account/code", "/api/account/sign-in"]);
    expect(await w.rows("session")).toHaveLength(1);
  });

  test("the writer's custom CSS is off while the window is open", async ({
    page,
    baseURL,
  }) => {
    await invited(page);
    await startEmpty(page, baseURL!, {
      ...defaultAppearance(),
      mode: "system",
      css: "body { outline: 3px solid red; }",
      cssEnabled: true,
    });
    await open(page);
    const outline = () =>
      page.evaluate(() => getComputedStyle(document.body).outlineStyle);
    await expect.poll(outline).toBe("solid");
    await page.evaluate(() => (location.hash = "#sign-in=ada@example.org"));
    const address = dialog(page, "Sign in");
    await expect(address).toBeVisible();
    expect(await outline()).toBe("none");
    // Also after the look was applied again.
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveClass(/dark/);
    expect(await outline()).toBe("none");
    await page.keyboard.press("Escape");
    await expect.poll(outline).toBe("solid");
  });

  test("somebody on the waitlist signs in from its menu, on a phone", async ({
    page,
  }) => {
    const { w } = await invited(page);
    await joined(page);
    await page.setViewportSize({ width: 390, height: 664 });
    await open(page);
    await page.getByRole("button", { name: "Show files", exact: true }).click();
    await account(page).click();
    await page.getByRole("menuitem", { name: "Sign in" }).click();
    const address = dialog(page, "Sign in");
    await address.getByLabel("Email").fill(ADA);
    await address.getByRole("button", { name: "Send code" }).click();
    const code = dialog(page, "Check your email");
    await expect(code).toBeVisible();
    // Turning the phone takes the file list away, not the window.
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(code).toContainText(ADA);
    await code.getByLabel("Code").fill((await lastCode(w))!);
    await code.getByRole("button", { name: "Sign in" }).click();
    await expect(code).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(account(page)).toHaveText("Aada");
    // The closed file list's strip has the same menu.
    await page.getByRole("button", { name: "Hide files" }).click();
    const strip = page.getByRole("navigation", { name: "Files" });
    await strip.getByRole("button", { name: "ada", exact: true }).click();
    await expect(page.getByRole("menu")).toContainText(ADA);
  });
});
