// Joining the waitlist from the screen: the form's checks, what each
// answer means, where the form goes, and who joined, kept on this device.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const { readEntry, readStatus, initials } = await loadTs("core/waitlist.ts");
const { tidyForm, formProblem, readAnswer, OFFLINE } = await loadTs(
  "core/waitlistForm.ts",
);

// The platform module reads the desktop bridge and storage as it loads.
const stored = new Map();
globalThis.window ??= {};
globalThis.localStorage = {
  getItem: (key) => stored.get(key) ?? null,
  setItem: (key, value) => stored.set(key, String(value)),
};
const platform = {
  ...(await loadTs("platform/waitlist.ts")),
  ...(await loadTs("platform/waitlistForm.ts")),
};

const form = {
  firstName: " Ada ",
  lastName: " Lovelace",
  email: " Ada@Example.org ",
  website: "",
};

test("the form is trimmed, its email in lower case, and checked before it goes", () => {
  const tidy = tidyForm(form);
  assert.deepEqual(tidy, {
    firstName: "Ada",
    lastName: "Lovelace",
    email: "ada@example.org",
    website: "",
  });
  assert.equal(formProblem(tidy), null);
  assert.equal(formProblem({ ...tidy, firstName: "" }), "Add your first name.");
  assert.equal(formProblem({ ...tidy, lastName: "" }), "Add your last name.");
  assert.match(formProblem({ ...tidy, lastName: "x".repeat(101) }), /100/);
  assert.equal(formProblem({ ...tidy, email: "" }), "Add your email address.");
  for (const email of ["ada", "ada@example", "a da@example.org", "@x.org"])
    assert.match(formProblem({ ...tidy, email }), /doesn’t look complete/);
  assert.match(
    formProblem({ ...tidy, email: `${"a".repeat(250)}@x.org` }),
    /doesn’t look complete/,
  );
});

test("each answer of the server means one thing to the writer", () => {
  assert.deepEqual(readAnswer(201, { status: "added" }), { kind: "added" });
  // An app from before "later" reads only the status: added.
  assert.deepEqual(readAnswer(201, { status: "added", email: "later" }), {
    kind: "later",
  });
  assert.deepEqual(readAnswer(200, { status: "already" }), {
    kind: "already",
  });
  assert.deepEqual(readAnswer(200, { status: "sent-recently" }), {
    kind: "sent-recently",
  });
  assert.equal(readAnswer(201, { status: "sent-recently" }).kind, "problem");
  const said = (status, body = { error: "x" }) => {
    const answer = readAnswer(status, body);
    assert.equal(answer.kind, "problem");
    return answer.message;
  };
  assert.match(said(400), /Check your name and email/);
  assert.match(said(429), /Too many tries/);
  assert.match(said(503), /isn’t open just now/);
  // A page in place of the answer, say a 404 from an older server.
  assert.match(said(404, null), /didn’t answer as expected/);
  assert.match(said(200, { status: "something" }), /didn’t answer/);
});

test("the avatar takes the first letter of each name", () => {
  assert.equal(
    initials({ firstName: "ada", lastName: "Lovelace", email: "" }),
    "AL",
  );
  assert.equal(initials({ firstName: "Ödön", lastName: "", email: "" }), "Ö");
});

test("what is stored on the device counts only when it is a whole entry", () => {
  const entry = { firstName: "Ada", lastName: "Lovelace", email: "a@b.org" };
  assert.deepEqual(readEntry(entry), entry);
  assert.equal(readEntry(null), null);
  assert.equal(readEntry("Ada"), null);
  assert.equal(readEntry({ ...entry, email: 3 }), null);
  assert.equal(readEntry({ ...entry, firstName: "" }), null);
  // The key and what the server said about it, when they are whole.
  const asked = { ...entry, key: "k".repeat(43), status: "confirmed" };
  assert.deepEqual(readEntry(asked), asked);
  assert.deepEqual(readEntry({ ...asked, status: "not-found" }), {
    ...asked,
    status: "not-found",
  });
  assert.deepEqual(readEntry({ ...asked, status: "maybe", key: 3 }), entry);
  assert.deepEqual(readEntry({ ...asked, key: "" }), {
    ...entry,
    status: "confirmed",
  });
});

test("the server's answer about a join: confirmed, pending, deleted, or nothing clear", () => {
  assert.equal(readStatus(200, { status: "confirmed" }), "confirmed");
  assert.equal(readStatus(200, { status: "pending" }), "pending");
  assert.equal(readStatus(404, { status: "not-found" }), "not-found");
  // Another server's 404, an error, a page in place of the answer.
  assert.equal(readStatus(404, { error: "Not available" }), null);
  assert.equal(readStatus(429, { error: "x" }), null);
  assert.equal(readStatus(503, null), null);
  assert.equal(readStatus(200, { status: "already" }), null);
});

test("the web app sends to its own server; the answer, or no connection, comes back", async () => {
  assert.equal(platform.waitlistAddress(), "/api/waitlist");
  assert.equal(platform.WAITLIST_ADDRESS, "https://writer.fdn.md/api/waitlist");
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push([url, init.method, JSON.parse(init.body)]);
    return new Response(JSON.stringify({ status: "already" }), {
      status: 200,
    });
  };
  assert.deepEqual(await platform.sendToWaitlist(tidyForm(form), "key"), {
    kind: "already",
  });
  assert.deepEqual(sent, [
    ["/api/waitlist", "POST", { ...tidyForm(form), key: "key" }],
  ]);
  globalThis.fetch = async () => new Response("<html>", { status: 502 });
  assert.equal((await platform.sendToWaitlist(form, "key")).kind, "problem");
  globalThis.fetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  assert.deepEqual(await platform.sendToWaitlist(form, "key"), {
    kind: "problem",
    message: OFFLINE,
  });
});

test("who joined is kept on the device and told to the buttons", () => {
  assert.equal(platform.joinedWaitlist(), null);
  let told = 0;
  const stop = platform.onWaitlistChange(() => told++);
  const entry = { firstName: "Ada", lastName: "Lovelace", email: "a@b.org" };
  assert.equal(platform.rememberJoined(entry), true);
  assert.equal(told, 1);
  assert.deepEqual(JSON.parse(stored.get("faden.waitlist")), entry);
  assert.deepEqual(platform.joinedWaitlist(), entry);
  stop();
  // A device that won't keep it says so; the entry holds for the session.
  globalThis.localStorage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  const other = { ...entry, firstName: "Grace" };
  assert.equal(platform.rememberJoined(other), false);
  assert.equal(told, 1);
  assert.deepEqual(platform.joinedWaitlist(), other);
});

test("each join's key is new: at least 128 random bits, in base64url", () => {
  const keys = new Set(
    Array.from({ length: 20 }, () => platform.newWaitlistKey()),
  );
  assert.equal(keys.size, 20);
  for (const key of keys) {
    assert.match(key, /^[A-Za-z0-9_-]+$/);
    assert.ok(Buffer.from(key, "base64url").length >= 16);
  }
});

test("the app asks whether the email was confirmed only for a keyed, unanswered entry, at most once a minute, and keeps the answer", async () => {
  const asked = [];
  let answer = () => new Response('{"status":"pending"}', { status: 200 });
  globalThis.fetch = async (url, init) => {
    asked.push([url, init.headers["X-Waitlist-Key"], init.cache]);
    return answer();
  };
  globalThis.localStorage.setItem = (key, value) =>
    stored.set(key, String(value));
  const entry = { firstName: "Ada", lastName: "Lovelace", email: "a@b.org" };
  // Joined before keys: never asked.
  platform.rememberJoined(entry);
  await platform.checkWaitlist(1_000_000);
  assert.deepEqual(asked, []);
  const keyed = { ...entry, key: "k".repeat(43) };
  platform.rememberJoined(keyed);
  let t = 2_000_000;
  await platform.checkWaitlist(t);
  assert.deepEqual(asked, [
    ["/api/waitlist/status", "k".repeat(43), "no-store"],
  ]);
  // Pending: nothing changes. Within the minute, not asked again.
  assert.deepEqual(platform.joinedWaitlist(), keyed);
  await platform.checkWaitlist(t + platform.ASK_EVERY - 1);
  assert.equal(asked.length, 1);
  // Offline, or an error: nothing changes.
  answer = () => {
    throw new TypeError("Failed to fetch");
  };
  await platform.checkWaitlist((t += platform.ASK_EVERY));
  answer = () => new Response("<html>", { status: 502 });
  await platform.checkWaitlist((t += platform.ASK_EVERY));
  answer = () => new Response('{"error":"x"}', { status: 404 });
  await platform.checkWaitlist((t += platform.ASK_EVERY));
  assert.equal(asked.length, 4);
  assert.deepEqual(platform.joinedWaitlist(), keyed);
  // Deleted after 7 days unconfirmed: kept, and not asked again.
  answer = () => new Response('{"status":"not-found"}', { status: 404 });
  await platform.checkWaitlist((t += platform.ASK_EVERY));
  assert.deepEqual(platform.joinedWaitlist(), {
    ...keyed,
    status: "not-found",
  });
  await platform.checkWaitlist((t += platform.ASK_EVERY));
  assert.equal(asked.length, 5);
  // Joined again: asked again, and confirmed is kept on the device.
  const again = { ...entry, key: "j".repeat(43) };
  platform.rememberJoined(again);
  answer = () => new Response('{"status":"confirmed"}', { status: 200 });
  await platform.checkWaitlist((t += platform.ASK_EVERY));
  assert.deepEqual(platform.joinedWaitlist(), {
    ...again,
    status: "confirmed",
  });
  assert.deepEqual(JSON.parse(stored.get("faden.waitlist")), {
    ...again,
    status: "confirmed",
  });
  await platform.checkWaitlist((t += platform.ASK_EVERY));
  assert.equal(asked.length, 6);
});
