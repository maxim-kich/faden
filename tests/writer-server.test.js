import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp, startServer } from "../server/index.js";
test("the writer server has no AI, account or research endpoints", async () => {
  const server = await startServer({ port: 0 });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.deepEqual(await (await fetch(base + "/api/status")).json(), {
      mode: "writer",
    });
    for (const path of ["ai", "ai/stream", "account/login", "search", "read"]) {
      const response = await fetch(base + "/api/" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(response.status, 404, path);
    }
    assert.equal(
      (
        await fetch(base + "/api/status", {
          headers: { Origin: "https://other.example" },
        })
      ).status,
      403,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("the writer server's stand-in waitlist answers as the live one does, until it stops", async () => {
  const server = await startServer({ port: 0 });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const join = async (body) => {
      const response = await fetch(base + "/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return [response.status, await response.json()];
    };
    const ada = { firstName: "Ada", lastName: "Lovelace", website: "" };
    assert.deepEqual(await join({ ...ada, email: " Ada@Example.org" }), [
      201,
      { status: "added" },
    ]);
    // Unconfirmed, emailed less than a day ago: no second email.
    assert.deepEqual(await join({ ...ada, email: "ada@example.org " }), [
      200,
      { status: "sent-recently" },
    ]);
    // The email isn't sent: the outbox shows it, with its link.
    const outbox = await (await fetch(base + "/api/waitlist/outbox")).text();
    const links = [...outbox.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(links.length, 1);
    const link = new URL(links[0]);
    assert.equal(link.origin, base);
    assert.equal(link.pathname, "/api/waitlist/confirm");
    // Opening the link confirms; again, it says so.
    const confirmed = await fetch(link);
    assert.equal(confirmed.status, 200);
    assert.match(await confirmed.text(), /You’re on the waitlist/);
    assert.match(await (await fetch(link)).text(), /already on the waitlist/);
    const unknown = new URL(link);
    unknown.searchParams.set("token", "0".repeat(64));
    assert.equal((await fetch(unknown)).status, 404);
    // Confirmed: already on the list.
    assert.deepEqual(await join({ ...ada, email: "ada@example.org " }), [
      200,
      { status: "already" },
    ]);
    // The hidden field filled: answered as added, and nothing kept.
    const bot = { ...ada, email: "bot@example.org", website: "x" };
    assert.deepEqual(await join(bot), [201, { status: "added" }]);
    assert.deepEqual(await join({ ...bot, website: "" }), [
      201,
      { status: "added" },
    ]);
    for (const wrong of [
      { ...ada, email: "ada" },
      { ...ada, firstName: " ", email: "b@example.org" },
      { ...ada, lastName: "x".repeat(101), email: "b@example.org" },
      { ...ada, email: `${"a".repeat(250)}@x.org` },
    ]) {
      const [status, body] = await join(wrong);
      assert.equal(status, 400);
      assert.equal(typeof body.error, "string");
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("the writer server's stand-in waitlist answers the app's question about its join, as the live one does", async () => {
  const server = await startServer({ port: 0 });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const join = async (key) =>
      (
        await fetch(base + "/api/waitlist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            firstName: "Ada",
            lastName: "Lovelace",
            email: "ada@example.org",
            website: "",
            key,
          }),
        })
      ).status;
    const ask = async (key) => {
      const response = await fetch(base + "/api/waitlist/status", {
        headers: key === undefined ? {} : { "X-Waitlist-Key": key },
      });
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      return [response.status, await response.json()];
    };
    const first = "a".repeat(43);
    const second = "b".repeat(43);
    assert.equal((await ask(undefined))[0], 400);
    assert.equal(await join("short"), 400);
    assert.deepEqual(await ask(first), [404, { status: "not-found" }]);
    assert.equal(await join(first), 201);
    assert.deepEqual(await ask(first), [200, { status: "pending" }]);
    // A second device joins the same email: both keys ask.
    assert.equal(await join(second), 200);
    assert.deepEqual(await ask(first), [200, { status: "pending" }]);
    assert.deepEqual(await ask(second), [200, { status: "pending" }]);
    const outbox = await (await fetch(base + "/api/waitlist/outbox")).text();
    await fetch(outbox.match(/href="([^"]+)"/)[1]);
    assert.deepEqual(await ask(first), [200, { status: "confirmed" }]);
    assert.deepEqual(await ask(second), [200, { status: "confirmed" }]);
    // Only the newest 5 keys of an email are kept.
    const more = ["c", "d", "e", "f", "g"].map((c) => c.repeat(43));
    for (const key of more) assert.equal(await join(key), 200);
    assert.deepEqual(await ask(first), [404, { status: "not-found" }]);
    assert.deepEqual(await ask(second), [404, { status: "not-found" }]);
    for (const key of more)
      assert.deepEqual(await ask(key), [200, { status: "confirmed" }]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("the writer server sends dictation's files, to be kept for good, and says plainly when one isn't there", async () => {
  const speech = mkdtempSync(path.join(os.tmpdir(), "faden-speech-"));
  mkdirSync(path.join(speech, "1"));
  writeFileSync(path.join(speech, "1/a.gz"), "packed");
  const app = await createApp({ speech });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = `http://127.0.0.1:${server.address().port}/speech/1/`;
    const found = await fetch(base + "a.gz");
    assert.equal(await found.text(), "packed");
    assert.match(found.headers.get("cache-control"), /max-age=31536000/);
    // As it is: the page checks the packed file.
    assert.equal(found.headers.get("content-encoding"), null);
    // Not the app's page, as for any other address.
    assert.equal((await fetch(base + "b.gz")).status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(speech, { recursive: true });
  }
});
