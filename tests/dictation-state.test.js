import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const { nextDictation, noDictation } = await loadTs("core/dictationState.ts");

/** The text and what dictation keeps, after `put` replaced from..to. */
function edit(text, old, from, to, put, more = {}, own) {
  const now = text.slice(0, from) + put + text.slice(to);
  const by = put.length - (to - from);
  const map = (at, side) =>
    at < from || (at === from && (side < 0 || to > from))
      ? at
      : at > to || (at === to && (side > 0 || to > from))
        ? at + by
        : side < 0
          ? from
          : from + put.length;
  const state = nextDictation(
    old,
    {
      edited: true,
      selected: true,
      byApp: false,
      map,
      edits: [{ from, to, size: put.length, breaks: /\s/.test(put) }],
      same: (a, b) => text.slice(a.from, a.to) === now.slice(b.from, b.to),
      ...more,
    },
    own,
    (at) => at,
  );
  return { now, state };
}
const on = { ...noDictation, mark: {} };
const open = (from, to) => ({
  from,
  to,
  replaced: null,
  lead: false,
  trail: false,
});

test("the voice goes along with the text before it, and with what is typed at it", () => {
  const old = { ...on, point: 5 };
  assert.equal(edit("the sea", old, 0, 0, "So ").state.point, 8);
  assert.equal(edit("the sea", old, 5, 5, "x").state.point, 6);
  assert.equal(edit("the sea", old, 6, 6, "x").state.point, 5);
  // Accepted: what is typed there comes behind the last words.
  assert.equal(
    edit("the sea", { ...old, closing: true }, 5, 5, "x").state.point,
    5,
  );
});

test("writing elsewhere accepts waiting words, unless the voice is on or the app wrote", () => {
  const old = { ...noDictation, open: open(4, 7) };
  assert.equal(edit("the sea", old, 0, 0, "So ").state.open, null);
  const waits = { from: 7, to: 10 };
  for (const [state, more] of [
    [{ ...old, mark: {} }, {}],
    [old, { byApp: true }],
  ]) {
    const { from, to } = edit("the sea", state, 0, 0, "So ", more).state.open;
    assert.deepEqual({ from, to }, waits);
  }
});

test("selected words are replaced only while nothing else is selected or typed", () => {
  const replace = { from: 4, to: 7 };
  const old = { ...on, point: 7, replace, next: [{ point: 7, replace }] };
  const typed = edit("the sea", old, 0, 0, "So ").state;
  assert.equal(typed.replace, null);
  assert.equal(typed.next[0].replace, null);
  // Once accepted, typing elsewhere leaves them to be replaced; changing
  // them doesn't.
  const closing = {
    ...old,
    closing: true,
    next: [{ point: 7, replace, closing: true }],
  };
  const moved = edit("the sea", closing, 0, 0, "So ").state;
  assert.deepEqual(moved.replace, { from: 7, to: 10 });
  assert.deepEqual(moved.next[0].replace, { from: 7, to: 10 });
  assert.equal(edit("the sea", closing, 5, 6, "o").state.replace, null);
});

test("words that replace others land where those end, whatever comes in behind them", () => {
  const replace = { from: 4, to: 7 };
  const old = { ...on, point: 7, next: [{ point: 7, replace }] };
  // The last words of the recording before.
  const { state } = edit("the old", old, 7, 7, " boat", {}, { point: 12 });
  assert.equal(state.point, 12);
  assert.deepEqual(state.next[0], { point: 7, replace, closing: undefined });
});

test("settled words darken where they are, until they are gone", () => {
  const settled = { from: 3, to: 7 };
  const { state } = edit("the", on, 3, 3, " sea", {}, { settled, point: 7 });
  assert.deepEqual(state.fresh, [settled]);
  assert.equal(state.point, 7);
  assert.deepEqual(edit("the sea", state, 0, 0, "x").state.fresh, [
    { from: 4, to: 8 },
  ]);
  assert.deepEqual(edit("the sea", state, 3, 7, "").state.fresh, []);
});
