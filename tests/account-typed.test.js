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

test("digits are taken however they are typed or pasted", () => {
  const { CODE_GROUP, ADDING_GROUP } = T;
  assert.equal(T.digitsOf("4821 7308", CODE_GROUP), "48217308");
  assert.equal(T.digitsOf("Your code: 4821-73081", CODE_GROUP), "48217308");
  assert.equal(T.digitsOf("123 4567", ADDING_GROUP), "123456");
  assert.ok(T.isWhole("48217308", CODE_GROUP));
  assert.ok(!T.isWhole("4821730", CODE_GROUP));
  assert.equal(T.spaced("4821", CODE_GROUP), "4821");
  assert.equal(T.spaced("48217", CODE_GROUP), "4821 7");
  assert.equal(T.spaced("123456", ADDING_GROUP), "123 456");
  const caret = (digits) => T.caretAfter(digits, CODE_GROUP);
  assert.deepEqual([0, 4, 5, 8].map(caret), [0, 4, 6, 9]);
});

test("how many characters of a recovery key are missing, or too many", () => {
  const key = "5AXR-JCVF-T5KJ-KKF1-JVGB-Q3VF-A021";
  assert.equal(T.missingOfKey(key), 0);
  assert.equal(T.missingOfKey(key.toLowerCase().replaceAll("-", " ")), 0);
  assert.equal(T.missingOfKey(key.slice(5)), 4);
  assert.equal(T.missingOfKey(`${key} 5`), -1);
  assert.equal(T.missingOfKey(""), 28);
});

test("a recovery key is found in what is pasted, whatever is around it", async () => {
  const S = await loadTs("core/account/recoverySheet.ts");
  const key = "5AXR-JCVF-T5KJ-KKF1-JVGB-Q3VF-A021";
  const file = S.sheetText({ code: key, number: 12, date: "31 December 2026" });
  for (const text of [
    key,
    `“${key}”.`,
    `\u200e${key}\u200e`,
    key.replaceAll("-", "\u200b.\r\n"),
    file,
    file.replaceAll("\n", "\r\n"),
    // As files said it before.
    file.replace("Key number 12", "Number 12"),
  ])
    assert.ok(T.keysIn(text).includes(key), text);
  assert.deepEqual(T.keysIn(key.replaceAll("-", "")), [
    key.replaceAll("-", ""),
  ]);
  assert.equal(T.keysIn(`${key} ${key.slice(0, 4)}`).length, 2, "which one?");
  for (const text of ["", key.slice(5), "Faden recovery key", `A${key}`])
    assert.deepEqual(T.keysIn(text), []);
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
    ["Faden recovery key", code, "Key number 2\n30 December 2026"],
  );
  assert.equal(words.length, 4);
  const page = S.sheetPage(sheet, "<svg></svg>");
  for (const part of [title, "Key number 2<br>30 December 2026", ...words])
    assert.ok(page.includes(part), part);
  assert.deepEqual(
    [...page.matchAll(/<span>(\w+)<\/span>/g)].map(([, group]) => group),
    code.split("-"),
  );
});
