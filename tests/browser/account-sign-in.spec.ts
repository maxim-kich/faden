import {
  account,
  ADA,
  dialog,
  invited,
  lastCode,
  open,
  pressRead,
  reach,
  notNow,
  signIn,
  signInLater,
  readIt,
} from "./accounts";
import { FLAGS_KEY } from "../../src/flags";
import { defaultAppearance } from "../../src/appearance";
import { startEmpty, test, expect, type Page } from "./test";

// Signing in and out on the screen, with the server's own code answering.
const EVE = "eve@example.org";
const WRONG_CODE = "That code doesn’t work. Check it, or ask for a new one.";
/** The button of an account that has no keys yet. */
const ADAS = "AadaNot set up yet";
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
  // The address goes all the same.
  expect(await page.evaluate(() => [location.hash, history.state])).toEqual([
    "",
    null,
  ]);
  // Also in a tab that is open.
  await page.evaluate(() => (location.hash = "#sign-in=eve@example.org"));
  await expect.poll(() => page.evaluate(() => location.hash)).toBe("");
  await expect(page.getByRole("dialog")).toHaveCount(1);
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

/** The files of the accounts part that a page asks for. */
const partsOf = (page: Page) => {
  const parts: string[] = [];
  page.on("request", (request) => {
    if (
      /\/(ui|platform)\/(account\/(?!on\.|start\.)|sync\/)/.test(request.url())
    )
      parts.push(request.url());
  });
  return parts;
};
/** Whether the button's window has a way to sign in. */
const signInShown = async (page: Page, is: boolean) => {
  await expect(account(page)).toHaveText("Join");
  await account(page).click();
  const window = dialog(page, "Accounts are coming");
  await expect(window).toBeVisible();
  await expect(window.getByRole("button", { name: "Sign in" })).toHaveCount(
    is ? 1 : 0,
  );
  await page.keyboard.press("Escape");
  await expect(window).toHaveCount(0);
};

test.describe("where everybody can sign in", () => {
  test.use({ flags: "invited" });
  test("they load only for a press of Sign in, from the waitlist's window or its menu; after Cancel all is as before", async ({
    page,
  }) => {
    const parts = partsOf(page);
    const { asked } = await invited(page);
    await open(page);
    await account(page).click();
    const waitlist = dialog(page, "Accounts are coming");
    await expect(waitlist).toContainText("Invited, or have an account?");
    expect(parts).toEqual([]);
    for (const name of await databases(page))
      expect(name).not.toMatch(/^faden-(account|sync)$/);

    // It can't be loaded at first.
    const file = /\/ui\/account\/accounts\b/;
    await page.route(file, (route) => route.abort());
    const press = () =>
      waitlist.getByRole("button", { name: "Sign in" }).click();
    await press();
    await expect(
      page.getByText("That didn’t work. Try again later."),
    ).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.unroute(file);
    await page.getByRole("button", { name: "Dismiss message" }).click();
    await account(page).click();
    await press();
    const address = dialog(page, "Sign in");
    await expect(address.getByLabel("Email")).toBeFocused();
    await address.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(account(page)).toHaveText("Join");
    await expect(account(page)).toBeFocused();
    expect(asked).toEqual([]);

    await joined(page);
    await page.reload();
    await expect(account(page)).toHaveText(/Ada$/);
    parts.length = 0;
    await account(page).click();
    await page.getByRole("menuitem", { name: "Sign in" }).click();
    await expect(dialog(page, "Check your email")).toContainText(ADA);
    expect(parts.length).toBeGreaterThan(0);
  });

  test("an invitation's link opens signing in, and every tab has the account until signing out", async ({
    page,
    context,
  }) => {
    // Ten pages, one after the other.
    test.slow();
    const other = page;
    const parts = partsOf(other);
    await open(other);
    expect(parts).toEqual([]);
    for (const name of await databases(other))
      expect(name).not.toMatch(/^faden-(account|sync)$/);

    const tab = await context.newPage();
    const { w } = await invited(tab);
    await reach(other, w);
    await open(tab, "/#sign-in=ada%40example.org");
    await expect(dialog(tab, "Sign in").getByLabel("Email")).toHaveValue(ADA);
    // The phone loads it again while the writer looks for the code. Of the link
    // nothing is left.
    await tab.reload();
    await expect(tab.locator(".tiptap")).toBeVisible();
    expect(await tab.evaluate(() => location.hash)).toBe("");
    await signInShown(tab, true);

    // A tab that was open before goes on as it was, and has them too. So have
    // its Settings, though they were open before.
    await other.keyboard.press("ControlOrMeta+,");
    await expect(other.getByRole("tab", { name: "Storage" })).toBeVisible();
    await expect(other.getByRole("tab", { name: "Account" })).toHaveCount(0);
    await other.keyboard.press("Escape");
    await expect(other.getByRole("dialog")).toHaveCount(0);
    await other.locator(".tiptap").click();
    await other.keyboard.type("Written ");
    await signInLater(tab, w);
    await expect(account(tab)).toHaveText(ADAS);
    await expect(account(other)).toHaveText(ADAS);
    await expect(other.locator(".tiptap")).toBeFocused();
    await other.keyboard.type("on.");
    await expect(other.locator(".tiptap")).toHaveText("Written on.");
    await other.keyboard.press("ControlOrMeta+,");
    await expect(other.getByRole("tab", { name: "Account" })).toBeVisible();
    await other.keyboard.press("Escape");

    // Each later start, except where a release hides them: that takes nothing.
    await open(other, "/?flags=-invited");
    await signInShown(other, false);
    await open(other);
    await expect(account(other)).toHaveText(ADAS);

    await account(other).click();
    await other.getByRole("menuitem", { name: "Sign out" }).click();
    await pressRead(other, "Sign out this device?", "Sign out");
    await expect(account(tab)).toHaveText("Join");
    for (const one of [other, tab]) {
      await signInShown(one, true);
      await one.reload();
      parts.length = 0;
      await signInShown(one, true);
    }
    expect(parts).toEqual([]);
  });

  test("sync's notes load them, and what a deleted account leaves doesn't", async ({
    page,
  }) => {
    await open(page);
    const note = (name: string) =>
      page.evaluate(
        (name) =>
          new Promise<void>((done, failed) => {
            const asked = indexedDB.open("faden-sync");
            asked.onupgradeneeded = () =>
              asked.result.createObjectStore("notes");
            asked.onerror = () => failed(asked.error);
            asked.onsuccess = () => {
              const tx = asked.result.transaction("notes", "readwrite");
              tx.objectStore("notes").put({ format: 1 }, name);
              tx.oncomplete = () => done(asked.result.close());
            };
          }),
        name,
      );
    await note("spared");
    const parts = partsOf(page);
    await page.reload();
    await signInShown(page, true);
    expect(parts.join()).not.toContain("/account/accounts");
    await note(`${"a".repeat(32)}.about`);
    await page.reload();
    await expect.poll(() => parts.join()).toContain("/account/accounts");
  });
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
    // Again if need be: under the tests' server React looks twice whether a code
    // is awaited, and the second look takes the message away.
    await expect(async () => {
      await email.press("Enter");
      await expect(address.getByRole("alert")).toHaveText(
        "Add your email address.",
        { timeout: 1000 },
      );
    }).toPass();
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
    await expect(code.getByRole("alert")).toHaveText(WRONG_CODE);
    await field.fill("");
    await page.keyboard.type(wrongOf(right));
    await expect(field).toHaveValue(/^\d{4} \d{4}$/);
    await field.press("Enter");
    // Gone while the server is asked, and there again.
    await expect(field).toBeFocused();
    await expect(code.getByRole("alert")).toHaveText(WRONG_CODE);

    // The page is closed to look at the email: the code is still awaited.
    await page.reload();
    await account(page).click();
    await way.click();
    await expect(code).toContainText(ADA);
    await field.fill(`${right.slice(0, 4)}-${right.slice(4)}`);
    await field.press("Enter");
    await notNow(page);
    await expect(account(page)).toHaveText(ADAS);
    await expect(account(page)).toBeFocused();

    await page.reload();
    await expect(account(page)).toHaveText(ADAS);
    await account(page).press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu).toContainText(ADA);
    await menu.getByRole("menuitem", { name: "Sign out" }).press("Enter");
    const leaving = dialog(page, "Sign out this device?");
    await expect(
      leaving.getByRole("button", { name: "Cancel" }),
      "a key that is still pressed answers nothing",
    ).toBeFocused();
    await readIt(page);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(leaving).toHaveCount(0);
    await expect(account(page)).toHaveText("Join");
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
    // The code is forgotten by then.
    await expect(address).toBeVisible();
    await page.keyboard.press("Escape");

    await signInLater(page, w);
    await expect(account(page)).toHaveText(ADAS);
    await open(page, "/?again#sign-in=eve%40example.org");
    await expect(account(page)).toHaveText(ADAS);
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
    // Wrong, and then wrong too often.
    for (const status of [401, 401, 401, 401, 401, 410]) {
      const answer = page.waitForResponse(/\/sign-in$/);
      await enter.click();
      expect((await answer).status()).toBe(status);
      await expect(enter).toBeEnabled();
      await expect(code.getByRole("alert")).toHaveText(WRONG_CODE);
    }
    await send.click();
    await expect(field).toHaveValue("");
    await expect(code.getByRole("alert")).toHaveCount(0);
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
    await signInLater(page, w);
    await w.db.prepare("DELETE FROM session").run();
    // A start asks how the keys stand, and learns it.
    await page.reload();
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
    await notNow(page);
    await expect(account(page)).toHaveText(ADAS);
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
    await notNow(page);
    await expect(account(page)).toHaveText(ADAS);
    await expect(dialog(other, "Sign in")).toHaveCount(0);
    await expect(account(other)).toHaveText(ADAS);
    await account(other).click();
    await other.getByRole("menuitem", { name: "Sign out" }).click();
    await pressRead(other, "Sign out this device?", "Sign out");
    await expect(account(page)).toHaveText("Join");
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
    await notNow(page);
    await expect(account(page)).toHaveText(ADAS);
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
    await notNow(page);
    await expect(account(page)).toHaveText(ADAS);
    expect(await w.rows("session")).toHaveLength(1);
  });

  test("the menu can't be loaded: the button stays, says so, and tries again", async ({
    page,
  }) => {
    const { w } = await invited(page);
    await signInLater(page, w);
    const file = /\/AccountMenu\b/;
    await page.route(file, (route) => route.abort());
    await page.reload();
    await expect(account(page)).toHaveText(ADAS);
    await account(page).click();
    const message = page.getByText("That didn’t work. Try again later.");
    await expect(message).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.getByRole("button", { name: "Dismiss message" }).click();
    await page.unroute(file);
    await account(page).click();
    await expect(page.getByRole("menu")).toContainText(ADA);
  });

  test("the menu grows as the button is pressed: letting go chooses nothing", async ({
    page,
  }) => {
    const { w } = await invited(page);
    await signInLater(page, w);
    const box = (await account(page).boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    const menu = page.getByRole("menu");
    await expect(menu).toContainText("Not set up yet");
    // With nothing to say, and then with something: until the menu is placed
    // anew, which takes a moment, an item lies over the button.
    const overButton = await page.evaluate(async (x) => {
      const path = "/src/ui/account/who.ts";
      const { setStanding } = await import(/* @vite-ignore */ path);
      const shown = document.querySelector("[role=menu]")!;
      const change = (keys: string) =>
        new Promise<void>((done) => {
          new MutationObserver((_, all) => {
            all.disconnect();
            done();
          }).observe(shown, { childList: true, subtree: true });
          setStanding({ is: "ok", keys, notice: null });
        });
      await change("ready");
      // Placed: right above the button again.
      const button = document.querySelector(".sidebar-footer .account-button")!;
      const gap = () =>
        button.getBoundingClientRect().top -
        shown.getBoundingClientRect().bottom;
      while (
        gap() < 0 ||
        gap() > 8 ||
        shown.getAnimations({ subtree: true }).length
      )
        await new Promise(requestAnimationFrame);
      await change("needed");
      // Which item it is, and how high, depends on the font.
      const { top, bottom } = button.getBoundingClientRect();
      for (let y = top + 1; y < bottom; y++) {
        const item = document
          .elementFromPoint(x, y)
          ?.closest("[role=menuitem]");
        if (!item) continue;
        item.dispatchEvent(
          new PointerEvent("pointerup", {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
          }),
        );
        return true;
      }
      return false;
    }, at.x);
    expect(overButton).toBe(true);
    await expect(menu).toContainText("Not added yet");
    await page.mouse.up();
    await expect(menu).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Once it is in its place, an item can still be chosen so.
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await page.mouse.down();
    await menu.getByRole("menuitem", { name: "Account", exact: true }).hover();
    await page.mouse.up();
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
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
      "This browser can’t keep your sign-in. It may be a private window.",
    );
    await other.click();
    await expect(dialog(page, "Sign in").getByLabel("Email")).toHaveValue(ADA);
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
    await expect(account(page)).toHaveText(ADAS);
    expect(asked.slice(0, 2)).toEqual([
      "/api/account/code",
      "/api/account/sign-in",
    ]);
    expect(asked.slice(2).every((path) => path === "/api/account")).toBe(true);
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

  test("the address that joined the waitlist here is sent a code at once, and only once; another one isn't", async ({
    page,
  }) => {
    const { asked } = await invited(page);
    await joined(page);
    await open(page);
    const codes = () =>
      asked.filter((path) => path === "/api/account/code").length;
    const code = dialog(page, "Check your email");
    const address = dialog(page, "Sign in");
    const email = address.getByLabel("Email");
    const again = async () => {
      await account(page).click();
      await page.getByRole("menuitem", { name: "Sign in" }).click();
      // Faded out: a press on the button before that closes the menu again.
      await expect(page.locator('[role="menu"]')).toHaveCount(0);
    };
    await again();
    await expect(code).toContainText(`If ${ADA} has an account`);
    await expect(code.getByLabel("Code")).toBeFocused();
    await expect(
      code.getByRole("link", { name: "Privacy notice" }),
    ).toBeVisible();
    await expect(code.getByRole("button", { name: "Sign in" })).toBeEnabled();
    expect(codes()).toBe(1);
    // It is awaited: also by its link, however that is written.
    await page.keyboard.press("Escape");
    await again();
    await expect(code).toBeVisible();
    await page.keyboard.press("Escape");
    const link = (address: string) =>
      page.evaluate((to) => void (location.hash = `#sign-in=${to}`), address);
    await link("Ada@Example.org");
    await expect(code).toBeVisible();
    expect(codes()).toBe(1);

    await code.getByRole("button", { name: "Use another address" }).click();
    await expect(email).toHaveValue(ADA);
    await page.keyboard.press("Escape");
    await link(EVE);
    await expect(email).toHaveValue(EVE);
    await page.keyboard.press("Escape");
    await link("%3Cb%3E");
    await expect(email).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(codes()).toBe(1);
    await link(ADA);
    await expect(code).toContainText(ADA);
    await expect(code.getByRole("button", { name: "Sign in" })).toBeEnabled();
    expect(codes()).toBe(2);
  });

  test("if no code can be sent at once, the address is there with the reason", async ({
    page,
  }) => {
    await invited(page);
    await joined(page);
    await open(page);
    await page.route("**/api/account/code", (route) => route.abort());
    const address = dialog(page, "Sign in");
    const again = async () => {
      await account(page).click();
      await page.getByRole("menuitem", { name: "Sign in" }).click();
      // Faded out: a press on the button before that closes the menu again.
      await expect(page.locator('[role="menu"]')).toHaveCount(0);
    };
    await again();
    await expect(address.getByRole("alert")).toHaveText(
      "We can’t reach our server. Try again when you’re online.",
    );
    await expect(address.getByLabel("Email")).toHaveValue(ADA);
    await expect(address.getByLabel("Email")).toBeFocused();
    await page.unroute("**/api/account/code");
    const code = dialog(page, "Check your email");
    for (let i = 0; i < 5; i++) {
      await address.getByRole("button", { name: "Send code" }).click();
      await code.getByRole("button", { name: "Use another address" }).click();
      await expect(address).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await again();
    await expect(address.getByRole("alert")).toHaveText(
      "No more codes for now. Try again in about 90 minutes.",
    );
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
    const code = dialog(page, "Check your email");
    await expect(code).toBeVisible();
    await expect.poll(() => lastCode(w)).toBeTruthy();
    // Turning the phone takes the file list away, not the window.
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(code).toContainText(ADA);
    await code.getByLabel("Code").fill((await lastCode(w))!);
    await code.getByRole("button", { name: "Sign in" }).click();
    await notNow(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(account(page)).toHaveText("ALAdaNot set up yet");
    // The closed file list's strip has the same menu.
    await page.getByRole("button", { name: "Hide files" }).click();
    const strip = page.getByRole("navigation", { name: "Files" });
    await strip.getByRole("button", { name: "Ada", exact: true }).click();
    await expect(page.getByRole("menu")).toContainText(`Ada Lovelace${ADA}`);
    await page.getByRole("menuitem", { name: "Account", exact: true }).click();
    const section = page.getByRole("region", { name: "Ada Lovelace" });
    await expect(section.getByText(ADA, { exact: true })).toBeVisible();
  });

  test("the name given to the waitlist isn't another person's", async ({
    page,
  }) => {
    const { w } = await invited(page);
    await w.invite("eve@example.org");
    await joined(page);
    await signIn(page, w, "eve@example.org");
    await notNow(page);
    await expect(account(page)).toHaveText("EeveNot set up yet");
    await account(page).click();
    await expect(page.getByRole("menu")).not.toContainText("Lovelace");
    await page.getByRole("menuitem", { name: "Account", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "eve@example.org" }),
    ).toBeVisible();
  });
});
