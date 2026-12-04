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
