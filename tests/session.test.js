import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const { createSession } = await loadTs("core/session.ts");
const { trackWriting } = await loadTs("goals.ts");

const counting = () => {
  const calls = [];
  return {
    calls,
    track(before, after) {
      calls.push([before, after]);
      return after;
    },
  };
};

test("a session starts empty and holds what was set", () => {
  const session = createSession(counting());
  assert.equal(session.get(), null);
  const w = { docs: [] };
  session.set(w);
  assert.equal(session.get(), w);
});

test("function updates see the newest value, also in the same tick", () => {
  const session = createSession(counting());
  const seen = [];
  session.set({ n: 1 });
  session.set((w) => (seen.push(w), { n: w.n + 1 }));
  session.set((w) => (seen.push(w), { n: w.n + 1 }));
  assert.deepEqual(seen, [{ n: 1 }, { n: 2 }]);
  assert.deepEqual(session.get(), { n: 3 });
});

test("each set is tracked once, against the value before it", () => {
  const ports = counting();
  const session = createSession(ports);
  const a = { n: 1 };
  const b = { n: 2 };
  session.set(a);
  session.set(() => b);
  assert.deepEqual(ports.calls, [
    [null, a],
    [a, b],
  ]);
});

test("what tracking returns is the value held", () => {
  const tracked = { n: "tracked" };
  const session = createSession({ track: () => tracked });
  session.set({ n: 1 });
  assert.equal(session.get(), tracked);
});

test("listeners run after the value is set, once per set", () => {
  const session = createSession(counting());
  const heard = [];
  session.subscribe(() => heard.push(session.get()));
  session.set({ n: 1 });
  session.set((w) => ({ n: w.n + 1 }));
  assert.deepEqual(heard, [{ n: 1 }, { n: 2 }]);
});

test("tracking runs before listeners are told", () => {
  const order = [];
  const session = createSession({
    track: (_, after) => (order.push("track"), after),
  });
  session.subscribe(() => order.push("listener"));
  session.set({});
  assert.deepEqual(order, ["track", "listener"]);
});

test("an unsubscribed listener is not told", () => {
  const session = createSession(counting());
  let heard = 0;
  const stop = session.subscribe(() => heard++);
  session.set({});
  stop();
  session.set({});
  assert.equal(heard, 1);
});

test("set works when taken off the session", () => {
  const session = createSession(counting());
  const { set } = session;
  set({ n: 1 });
  set((w) => ({ n: w.n + 1 }));
  assert.deepEqual(session.get(), { n: 2 });
});

test("words written are counted once per change with trackWriting", () => {
  const session = createSession({ track: trackWriting });
  const doc = (markdown) => ({ id: "a", title: "A", markdown });
  const first = { docs: [doc("one")], activeId: "a", goals: {} };
  session.set(first);
  session.set((w) => ({ ...w, docs: [doc("one two three")] }));
  // Summed over days, so a change made at midnight counts the same.
  const days = Object.values(session.get().goals.days);
  assert.equal(
    days.reduce((sum, day) => sum + day.words, 0),
    2,
  );
});

test("set(null) is tracked and held", () => {
  const ports = counting();
  const session = createSession(ports);
  const a = { n: 1 };
  session.set(a);
  session.set(null);
  assert.equal(session.get(), null);
  assert.equal(ports.calls[1][0], a);
  assert.equal(ports.calls[1][1], null);
});

test("a set with the same reference is still tracked and told", () => {
  const ports = counting();
  const session = createSession(ports);
  let heard = 0;
  session.subscribe(() => heard++);
  const a = { n: 1 };
  session.set(a);
  session.set(a);
  assert.equal(ports.calls.length, 2);
  assert.equal(ports.calls[1][0], a);
  assert.equal(ports.calls[1][1], a);
  assert.equal(heard, 2);
  assert.equal(session.get(), a);
});

test("update functions and tracking receive the held value itself", () => {
  const ports = counting();
  const session = createSession(ports);
  const a = { n: 1 };
  const b = { n: 2 };
  session.set(a);
  let given;
  session.set((w) => ((given = w), b));
  assert.equal(given, a);
  assert.equal(ports.calls[1][0], a);
  assert.equal(ports.calls[1][1], b);
});

test("an update function that throws changes nothing and tells no one", () => {
  const ports = counting();
  const session = createSession(ports);
  const a = { n: 1 };
  session.set(a);
  let heard = 0;
  session.subscribe(() => heard++);
  assert.throws(
    () =>
      session.set(() => {
        throw new Error("no");
      }),
    /no/,
  );
  assert.equal(session.get(), a);
  assert.equal(heard, 0);
  assert.equal(ports.calls.length, 1);
  session.set((w) => ({ n: w.n + 1 }));
  assert.deepEqual(session.get(), { n: 2 });
  assert.equal(heard, 1);
});

test("tracking that throws changes nothing and tells no one", () => {
  let fail = false;
  const session = createSession({
    track: (_, after) => {
      if (fail) throw new Error("no");
      return after;
    },
  });
  const a = { n: 1 };
  session.set(a);
  let heard = 0;
  session.subscribe(() => heard++);
  fail = true;
  assert.throws(() => session.set({ n: 2 }), /no/);
  assert.equal(session.get(), a);
  assert.equal(heard, 0);
  fail = false;
  const c = { n: 3 };
  session.set(c);
  assert.equal(session.get(), c);
  assert.equal(heard, 1);
});

test("a set inside an update function: the outer one is tracked against the value before it", () => {
  // As in useTrackedWorkspace: the previous value is read before the update
  // function runs, so the outer set is tracked against it and wins.
  const ports = counting();
  const session = createSession(ports);
  const a = { n: 1 };
  const inner = { n: "inner" };
  const outer = { n: "outer" };
  session.set(a);
  const heard = [];
  session.subscribe(() => heard.push(session.get()));
  session.set((w) => {
    assert.equal(w, a);
    session.set(inner);
    return outer;
  });
  assert.equal(session.get(), outer);
  assert.deepEqual(ports.calls.slice(1), [
    [a, inner],
    [a, outer],
  ]);
  assert.equal(heard[0], inner);
  assert.equal(heard[1], outer);
});

test("a set inside a listener: later listeners read the newest value", () => {
  const session = createSession(counting());
  const a = { n: 1 };
  const b = { n: 2 };
  let once = true;
  session.subscribe(() => {
    if (once) {
      once = false;
      session.set(b);
    }
  });
  const later = [];
  session.subscribe(() => later.push(session.get()));
  session.set(a);
  assert.equal(session.get(), b);
  assert.equal(later.length, 2);
  assert.equal(later[0], b);
  assert.equal(later[1], b);
});
