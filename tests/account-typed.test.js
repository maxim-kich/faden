// What a writer types to sign in, and what a link brings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
import { invitationEmail } from "../cloudflare/account/emails.js";

const T = await loadTs("core/account/typed.ts");

test("the link in an invitation's email fills in its address", () => {
  for (const address of [
    "ada@example.org",
    "a.b+c&d='%{x}~@xn--bcher-kva.de",
  ]) {
    const { text } = invitationEmail(address, "https://writer.fdn.md", 0);
    const [, link] = text.match(/#sign-in=(\S+)/);
    assert.equal(T.linkedAddress(link), address);
  }
});

test("a link that brings anything else fills in nothing", () => {
  const odd = [
    "",
    "%",
    "ada",
    "ada@example",
    "<b>@example.org x",
    "ada@example.org\n",
    "ada\u202e@example.org",
    `${"a".repeat(260)}@example.org`,
  ];
  for (const text of odd)
    assert.equal(
      T.linkedAddress(text === "%" ? text : encodeURIComponent(text)),
      "",
    );
});

test("a code is taken however it is typed or pasted", () => {
  assert.equal(T.codeDigits("4821 7308"), "48217308");
  assert.equal(T.codeDigits("Your code: 4821-73081"), "48217308");
  assert.ok(T.isWholeCode("48217308"));
  assert.ok(!T.isWholeCode("4821730"));
  assert.equal(T.spacedCode("4821"), "4821");
  assert.equal(T.spacedCode("48217"), "4821 7");
  assert.deepEqual([0, 4, 5, 8].map(T.caretAfter), [0, 4, 6, 9]);
});
