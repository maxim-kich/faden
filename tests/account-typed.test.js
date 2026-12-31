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

test("the last group of a recovery key, however it is typed", () => {
  const key = "5AXR-JCVF-T5KJ-KKF1-JVGB-Q3VF-A021";
  for (const typed of ["A021", " a021\n", "a0 21", "AO2l", "A-0-2-I", key])
    assert.ok(T.isLastGroup(typed, key), typed);
  for (const typed of ["", "A02", "5AXR", "AA021", "A021A021", key.slice(5)])
    assert.ok(!T.isLastGroup(typed, key), typed);
});

test("the sheet and the file say the same, and name nobody", async () => {
  const S = await loadTs("core/account/recoverySheet.ts");
  const code = "5AXR-JCVF-T5KJ-KKF1-JVGB-Q3VF-A52X";
  const sheet = { code, number: 2, date: "30 December 2026", time: "14.20" };
  assert.equal(S.sheetName(sheet), "Faden recovery key 2, 14.20");
  const text = S.sheetText(sheet);
  const [title, key, about, ...words] = text.trimEnd().split("\n\n");
  assert.deepEqual(
    [title, key, about],
    ["Faden recovery key", code, "Number 2\n30 December 2026"],
  );
  assert.equal(words.length, 4);
  const page = S.sheetPage(sheet, "<svg></svg>");
  for (const part of [title, "Number 2<br>30 December 2026", ...words])
    assert.ok(page.includes(part), part);
  assert.deepEqual(
    [...page.matchAll(/<span>(\w+)<\/span>/g)].map(([, group]) => group),
    code.split("-"),
  );
});
