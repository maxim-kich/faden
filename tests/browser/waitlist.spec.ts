import type { Page, Route } from "@playwright/test";
import { test, expect } from "./test";

// The account button opens the waitlist for accounts and sync. The test
// server has no waitlist of its own, so each test answers for it.
async function start(page: Page) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
}
const footer = (page: Page) => page.locator(".sidebar-footer");

test("joining the waitlist: an error to try again, then check your email, and the name in the footer after a reload", async ({
  page,
}) => {
  const sent: unknown[] = [];
  const answers = [
    { status: 503, body: { error: "No database." } },
    { status: 201, body: { status: "added" } },
    { status: 200, body: { status: "sent-recently" } },
  ];
  await page.route("**/api/waitlist", (route: Route) => {
    sent.push(route.request().postDataJSON());
    const answer = answers.shift()!;
    return route.fulfill({ status: answer.status, json: answer.body });
  });
  const keys: (string | null)[] = [];
  await page.route("**/api/waitlist/status", (route: Route) => {
    keys.push(route.request().headers()["x-waitlist-key"] ?? null);
    return route.fulfill({ status: 200, json: { status: "pending" } });
  });
  await start(page);
  // Settings and statistics are icons beside the account button.
  await expect(
    footer(page).getByRole("button", { name: "Settings", exact: true }),
  ).toHaveText("");
  const account = footer(page).locator(".account-button");
  await expect(account).toHaveText("Join");
  // From the keyboard, so the focus has a place to come back to.
  await account.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: "Accounts are coming",
  });
  await expect(dialog).toBeVisible();
  const first = dialog.getByLabel("First name");
  await expect(first).toBeFocused();

  // Checked before it goes: nothing is sent without a whole email.
  await first.fill("Ada");
  await dialog.getByLabel("Last name").fill("Lovelace");
  await dialog.getByLabel("Email").fill("ada@example");
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(
    "That email address doesn’t look complete.",
  );
  expect(sent).toHaveLength(0);

  // The server can't take it: said in plain words, the form kept.
  await dialog.getByLabel("Email").fill(" Ada@Example.org ");
  await dialog.getByRole("button", { name: "Join the waitlist" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "The waitlist isn’t open just now. Try again later.",
  );
  await expect(dialog.getByLabel("First name")).toHaveValue("Ada");
  await dialog.getByRole("button", { name: "Try again" }).click();
  const sentDialog = page.getByRole("dialog", { name: "Check your email" });
  await expect(sentDialog).toBeVisible();
  await expect(sentDialog).toContainText("The link is valid for 7 days.");
  // Each join sends a new random key, to ask later whether it was
  // confirmed.
  const joined = {
    firstName: "Ada",
    lastName: "Lovelace",
    email: "ada@example.org",
    website: "",
    key: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
  };
  expect(sent).toEqual([joined, joined]);
  const key = (sent[1] as { key: string }).key;
  expect(key).not.toBe((sent[0] as { key: string }).key);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The focus is back on the button that opened it.
  await expect(account).toBeFocused();

  // After a reload the footer shows the first name. It opens a small menu,
  // not the dialog: who joined, and that the waitlist counts them once
  // their email is confirmed, which the app asked with the key, in a
  // header.
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  const named = footer(page).getByRole("button", { name: "Ada", exact: true });
  await expect(named.locator(".account-avatar")).toHaveText("AL");
  await named.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu).toContainText("Ada Lovelace");
  await expect(menu).toContainText("ada@example.org");
  await expect(menu).toContainText(
    "On the waitlist once your email is confirmed",
  );
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => keys).toEqual([key]);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(named).toBeFocused();
  // A click outside closes it too.
  await named.click();
  await expect(menu).toBeVisible();
  await page.mouse.click(700, 400);
  await expect(menu).toHaveCount(0);
  expect(sent).toHaveLength(2);

  // The email got lost: the menu opens the form again, filled in. Less
  // than a day after the first, no new email is sent, and the dialog says
  // so.
  await named.click();
  await menu.getByRole("menuitem", { name: "Send the email again" }).click();
  const again = page.getByRole("dialog", { name: "Accounts are coming" });
  await expect(again.getByLabel("First name")).toHaveValue("Ada");
  await expect(again.getByLabel("Last name")).toHaveValue("Lovelace");
  await expect(again.getByLabel("Email")).toHaveValue("ada@example.org");
  await expect(again.getByLabel("First name")).toBeFocused();
  await again.getByRole("button", { name: "Join the waitlist" }).click();
  const recently = page.getByRole("dialog", { name: "Check your email" });
  await expect(recently).toContainText(
    "Faden sent you an email less than a day ago. Check your spam folder. You can ask for a new one tomorrow.",
  );
  expect(sent).toHaveLength(3);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(named).toBeFocused();
});

test("an email already on the list says so, and the closed file list's strip shows the first name and its menu", async ({
  page,
}) => {
  await page.route("**/api/waitlist", (route: Route) =>
    route.fulfill({ status: 200, json: { status: "already" } }),
  );
  await start(page);
  await footer(page).getByRole("button", { name: "Join", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "Accounts are coming",
  });
  await dialog.getByLabel("First name").fill("Grace");
  await dialog.getByLabel("Last name").fill("Hopper");
  await dialog.getByLabel("Email").fill("grace@example.org");
  await dialog.getByLabel("Email").press("Enter");
  await expect(
    page.getByRole("dialog", { name: "You’re already on the waitlist" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    footer(page).getByRole("button", { name: "Grace", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Hide files" }).click();
  const strip = page.getByRole("navigation", { name: "Files" });
  const avatar = strip.getByRole("button", { name: "Grace", exact: true });
  await avatar.press("Enter");
  // Confirmed already: no email to send again.
  const menu = page.getByRole("menu");
  await expect(menu).toContainText("Grace Hopper");
  await expect(menu).toContainText("You’re on the waitlist");
  await expect(menu.getByRole("menuitem")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(avatar).toBeFocused();
});

test("the menu says when the waitlist entry wasn't found, and once the email is confirmed", async ({
  page,
}) => {
  await page.route("**/api/waitlist", (route: Route) =>
    route.fulfill({ status: 201, json: { status: "added" } }),
  );
  let answer = { status: 404, json: { status: "not-found" } };
  await page.route("**/api/waitlist/status", (route: Route) =>
    route.fulfill(answer),
  );
  await start(page);
  await footer(page).getByRole("button", { name: "Join", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Accounts are coming" });
  await dialog.getByLabel("First name").fill("Ada");
  await dialog.getByLabel("Last name").fill("Lovelace");
  await dialog.getByLabel("Email").fill("ada@example.org");
  await dialog.getByLabel("Email").press("Enter");
  await page
    .getByRole("dialog", { name: "Check your email" })
    .getByRole("button", { name: "Done" })
    .click();
  // Opening the menu asks: the server has no entry for this key (deleted
  // after 7 days unconfirmed, or the key dropped after newer joins). The
  // menu says only that, not why.
  const named = footer(page).getByRole("button", { name: "Ada", exact: true });
  await named.click();
  const menu = page.getByRole("menu");
  await expect(menu).toContainText("Your waitlist entry wasn’t found");
  await expect(menu).not.toContainText("in time");
  const again = menu.getByRole("menuitem", { name: "Send the email again" });
  await again.click();
  await page
    .getByRole("dialog", { name: "Accounts are coming" })
    .getByRole("button", { name: "Join the waitlist" })
    .click();
  await page
    .getByRole("dialog", { name: "Check your email" })
    .getByRole("button", { name: "Done" })
    .click();
  // Joined again: waiting for the new email's link.
  await named.click();
  await expect(menu).toContainText(
    "On the waitlist once your email is confirmed",
  );
  await page.keyboard.press("Escape");
  // Confirmed from the email: the app asks as it starts.
  answer = { status: 200, json: { status: "confirmed" } };
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  await named.click();
  await expect(menu).toContainText("You’re on the waitlist");
  await expect(menu.getByRole("menuitem")).toHaveCount(0);
});

test("when the email goes out later, the dialog says so and the writer counts as joined", async ({
  page,
}) => {
  await page.route("**/api/waitlist", (route: Route) =>
    route.fulfill({ status: 201, json: { status: "added", email: "later" } }),
  );
  await page.route("**/api/waitlist/status", (route: Route) =>
    route.fulfill({ status: 200, json: { status: "pending" } }),
  );
  await start(page);
  await footer(page).getByRole("button", { name: "Join", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Accounts are coming" });
  await dialog.getByLabel("First name").fill("Ada");
  await dialog.getByLabel("Last name").fill("Lovelace");
  await dialog.getByLabel("Email").fill("ada@example.org");
  await dialog.getByLabel("Email").press("Enter");
  const later = page.getByRole("dialog", { name: "Almost on the waitlist" });
  await expect(later).toContainText(
    "Faden will email you a link to confirm your address, usually within a day. There is nothing to do until then.",
  );
  await later.getByRole("button", { name: "Done" }).click();
  await footer(page).getByRole("button", { name: "Ada", exact: true }).click();
  await expect(page.getByRole("menu")).toContainText(
    "On the waitlist once your email is confirmed",
  );
});
