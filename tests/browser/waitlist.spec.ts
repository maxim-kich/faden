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
  await start(page);
  // Settings and statistics are icons beside the account button.
  await expect(
    footer(page).getByRole("button", { name: "Settings", exact: true }),
  ).toHaveText("");
  const account = footer(page).locator(".account-button");
  await expect(account).toHaveText("Join waitlist");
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
  expect(sent).toEqual([
    {
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.org",
      website: "",
    },
    {
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.org",
      website: "",
    },
  ]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The focus is back on the button that opened it.
  await expect(account).toBeFocused();

  // After a reload the footer shows the first name. It opens a small menu,
  // not the dialog: who joined, and that the waitlist counts them once
  // their email is confirmed (the app can't know whether it was).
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
  await footer(page).getByRole("button", { name: "Join waitlist" }).click();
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
  const menu = page.getByRole("menu");
  await expect(menu).toContainText("Grace Hopper");
  await expect(menu).toContainText(
    "On the waitlist once your email is confirmed",
  );
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(avatar).toBeFocused();
});
