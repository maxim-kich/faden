import { test, expect } from "./test";
import { cases } from "../keys-cases.js";
import { pairingCases } from "../keys-pairing-cases.js";

// The keys and what they lock (src/keys/), with each browser's own
// cryptography and packing. Nothing in the app uses them yet, so they are
// loaded into an empty page. tests/keys.test.js runs the same cases in Node.
for (const { name } of [...cases, ...pairingCases])
  test(name, async ({ page }) => {
    await page.route("**/empty", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
    );
    await page.goto("/empty");
    const failed = await page.evaluate(async (name) => {
      const load = (path: string) => import(/* @vite-ignore */ path);
      const parts = [
        "bytes",
        "accountKey",
        "items",
        "recovery",
        "cpace",
        "pairing",
      ];
      const files = [...parts.map((part) => `inner/${part}`), "index"];
      const keys = Object.assign(
        {},
        ...(await Promise.all(
          files.map((file) => load(`/src/keys/${file}.ts`)),
        )),
      );
      const { cases } = await load("/tests/keys-cases.js");
      const { pairingCases } = await load("/tests/keys-pairing-cases.js");
      const examples = await (await fetch("/tests/keys-examples.json")).json();
      const { run } = [...cases, ...pairingCases].find(
        (c: { name: string }) => c.name === name,
      );
      try {
        await run(keys, examples, "browsers");
        return "";
      } catch (error) {
        return String(error);
      }
    }, name);
    expect(failed).toBe("");
  });
