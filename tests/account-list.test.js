// How the account's devices are told to the writer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const { inOrder, lastSeen } = await loadTs("core/account/devices.ts");
const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 30, 23, 30);
const today = Math.floor(now / DAY);
const seen = (days, rest) =>
  lastSeen({ this: false, seenDay: today - days, ...rest }, now);
const day = (days, year) =>
  new Date(now - days * DAY).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year,
    timeZone: "UTC",
  });

test("when a device was last seen, by the server's days", () => {
  assert.equal(seen(5, { this: true }), "This device");
  assert.equal(seen(0), "Seen today");
  assert.equal(seen(-1), "Seen today", "the clock here is behind");
  assert.equal(seen(1), "Seen yesterday");
  assert.equal(seen(3), `Seen on ${day(3)}`);
  assert.equal(seen(30), `Seen on ${day(30)}`);
  assert.equal(seen(31), `Not seen since ${day(31)}`);
  assert.equal(seen(400), `Not seen since ${day(400, "numeric")}`);
});

test("this device first, then the one seen last", () => {
  const device = (id, seenDay, added = 0) => ({
    id,
    seenDay,
    added,
    this: id === "here",
  });
  const all = [
    device("old", 1),
    device("new", 9),
    device("newer", 9, 5),
    device("here", 4),
  ];
  assert.deepEqual(
    inOrder(all).map(({ id }) => id),
    ["here", "newer", "new", "old"],
  );
  assert.equal(all[0].id, "old", "the list itself stays");
});
