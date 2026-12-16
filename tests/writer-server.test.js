import test from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../server/index.js";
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
