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

// Saving. The save function is held by the test: each call waits until the
// test lets it succeed or fail, so the order of calls can be read exactly.
const holding = () => {
  const calls = [];
  return {
    calls,
    track: (_, after) => after,
    save(w) {
      let ok, fail;
      const done = new Promise((resolve, reject) => {
        ok = resolve;
        fail = reject;
      });
      calls.push({ w, ok, fail });
      return done;
    },
  };
};
/** Lets every continuation that can run, run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));
const listen = (session) => {
  const heard = [];
  session.onSave(({ error, ...event }) =>
    heard.push({
      ...event,
      ...(error ? { message: error.message } : {}),
      unsaved: session.unsaved(),
      count: event.count,
      saveCount: session.saveCount(),
      saveFailure: session.saveFailure(),
    }),
  );
  return heard;
};

test("saving with no workspace does nothing and resolves true", async () => {
  const ports = holding();
  const session = createSession(ports);
  const heard = listen(session);
  const saving = session.save();
  assert.equal(await saving, true);
  assert.equal(ports.calls.length, 0);
  assert.equal(session.saveCount(), 0);
  assert.deepEqual(heard, []);
});

test("a session starts saved, with nothing stored and no failure", () => {
  const session = createSession(holding());
  assert.equal(session.stored(), null);
  assert.equal(session.unsaved(), false);
  assert.equal(session.saveFailure(), "");
  assert.equal(session.saveCount(), 0);
  session.set({ n: 1 });
  assert.equal(session.unsaved(), true);
});

test("a save that works: Saving… at once, then saved with its count once stored", async () => {
  const ports = holding();
  const session = createSession(ports);
  const heard = listen(session);
  const a = { n: 1 };
  session.set(a);
  const saving = session.save();
  // At once, in the call: "saving" is told once the save is counted and
  // queued.
  assert.deepEqual(heard, [
    {
      kind: "saving",
      unsaved: true,
      count: undefined,
      saveCount: 1,
      saveFailure: "",
    },
  ]);
  assert.equal(session.saveCount(), 1);
  // Storage is reached only after the queue before it, never in the call.
  assert.equal(ports.calls.length, 0);
  await settle();
  assert.equal(ports.calls.length, 1);
  assert.equal(ports.calls[0].w, a);
  assert.equal(session.unsaved(), true);
  ports.calls[0].ok();
  assert.equal(await saving, true);
  assert.equal(session.stored(), a);
  assert.equal(session.unsaved(), false);
  assert.deepEqual(heard.slice(1), [
    { kind: "saved", count: 1, unsaved: false, saveCount: 1, saveFailure: "" },
  ]);
});

test("a save that fails while its writing is the newest: told, with its message", async () => {
  const ports = holding();
  const session = createSession(ports);
  const heard = listen(session);
  const a = { n: 1 };
  session.set(a);
  const saving = session.save();
  await settle();
  ports.calls[0].fail(new Error("full"));
  assert.equal(await saving, false);
  assert.equal(session.stored(), null);
  assert.equal(session.unsaved(), true);
  assert.equal(session.saveFailure(), "full");
  assert.deepEqual(heard.slice(1), [
    {
      kind: "failed",
      message: "full",
      count: undefined,
      unsaved: true,
      saveCount: 1,
      saveFailure: "full",
    },
  ]);
});

test("a failure superseded by a newer edit is not told and leaves the last failure", async () => {
  const ports = holding();
  const session = createSession(ports);
  const heard = listen(session);
  session.set({ n: 1 });
  const saving = session.save();
  await settle();
  session.set({ n: 2 });
  ports.calls[0].fail(new Error("full"));
  assert.equal(await saving, false);
  assert.equal(session.saveFailure(), "");
  assert.deepEqual(
    heard.map((e) => e.kind),
    ["saving"],
  );
});

test("a save that works while a newer edit waits: told saved, but still unsaved", async () => {
  const ports = holding();
  const session = createSession(ports);
  const heard = listen(session);
  const a = { n: 1 };
  session.set(a);
  const saving = session.save();
  await settle();
  session.set({ n: 2 });
  ports.calls[0].ok();
  assert.equal(await saving, true);
  assert.equal(session.stored(), a);
  assert.deepEqual(heard.slice(1), [
    { kind: "saved", count: 1, unsaved: true, saveCount: 1, saveFailure: "" },
  ]);
});

test("the last failure's message stays after a later save works", async () => {
  // The screen clears a message only if it is still this one.
  const ports = holding();
  const session = createSession(ports);
  session.set({ n: 1 });
  const first = session.save();
  await settle();
  ports.calls[0].fail(new Error("full"));
  await first;
  const second = session.save();
  await settle();
  ports.calls[1].ok();
  assert.equal(await second, true);
  assert.equal(session.saveFailure(), "full");
  assert.equal(session.unsaved(), false);
});

for (const outcome of ["works", "fails"]) {
  test(`a second save reaches storage only once the first has settled, when it ${outcome}`, async () => {
    const ports = holding();
    const session = createSession(ports);
    const a = { n: 1 };
    const b = { n: 2 };
    session.set(a);
    const first = session.save();
    session.set(b);
    const second = session.save();
    // The tail of the queue is the newest save, published in the call.
    assert.equal(session.saveQueue(), second);
    assert.equal(session.saveCount(), 2);
    await settle();
    assert.equal(ports.calls.length, 1);
    assert.equal(ports.calls[0].w, a);
    // However long the first takes, the second waits.
    await settle();
    await settle();
    assert.equal(ports.calls.length, 1);
    if (outcome === "works") ports.calls[0].ok();
    else ports.calls[0].fail(new Error("full"));
    // Its snapshot was taken when it was asked for.
    session.set({ n: 3 });
    assert.equal(await first, outcome === "works");
    await settle();
    assert.equal(ports.calls.length, 2);
    assert.equal(ports.calls[1].w, b);
    ports.calls[1].ok();
    assert.equal(await second, true);
    assert.equal(session.stored(), b);
    assert.equal(session.unsaved(), true);
  });
}

test("two saves queued behind one run one at a time, in order, with counts taken when asked", async () => {
  const ports = holding();
  const session = createSession(ports);
  const heard = listen(session);
  const ws = [{ n: 1 }, { n: 2 }, { n: 3 }];
  const saves = ws.map((w, i) => {
    session.set(w);
    const saving = session.save();
    assert.equal(session.saveCount(), i + 1);
    assert.equal(session.saveQueue(), saving);
    return saving;
  });
  for (let i = 0; i < 3; i++) {
    await settle();
    assert.equal(ports.calls.length, i + 1);
    assert.equal(ports.calls[i].w, ws[i]);
    ports.calls[i].ok();
    assert.equal(await saves[i], true);
  }
  assert.deepEqual(
    heard.map((e) => [e.kind, e.count, e.unsaved]),
    [
      ["saving", undefined, true],
      ["saving", undefined, true],
      ["saving", undefined, true],
      ["saved", 1, true],
      ["saved", 2, true],
      ["saved", 3, false],
    ],
  );
  assert.equal(session.stored(), ws[2]);
});

test("a save asked for while one is under way has the next count before storage hears of it", async () => {
  const ports = holding();
  const session = createSession(ports);
  session.set({ n: 1 });
  session.save();
  await settle();
  session.set({ n: 2 });
  session.save();
  assert.equal(session.saveCount(), 2);
  assert.equal(ports.calls.length, 1);
  ports.calls[0].ok();
  await settle();
  assert.equal(session.saveCount(), 2);
});

test("a save listener that stops is not told", async () => {
  const ports = holding();
  const session = createSession(ports);
  let heard = 0;
  const stop = session.onSave(() => heard++);
  session.set({ n: 1 });
  session.save();
  stop();
  await settle();
  ports.calls[0].ok();
  await settle();
  assert.equal(heard, 1);
});

test("save works when taken off the session", async () => {
  const ports = holding();
  const session = createSession(ports);
  const { save } = session;
  session.set({ n: 1 });
  const saving = save();
  await settle();
  ports.calls[0].ok();
  assert.equal(await saving, true);
});

// A storage function that answers each call when the test says, and logs
// which writing reached it, in order.
const logging = () => {
  const writes = [];
  const pending = [];
  return {
    writes,
    pending,
    track: (_, after) => after,
    save(w) {
      writes.push(w.n);
      return new Promise((resolve, reject) =>
        pending.push({ resolve, reject }),
      );
    },
  };
};
/** Answers each storage call as it arrives, until nothing more comes. */
const answerAll = async (ports, answer) => {
  for (let i = 0; i < 20; i++) {
    await settle();
    while (ports.pending.length) answer(ports.pending.shift());
  }
};

for (const kind of ["saving", "saved", "failed"]) {
  test(`a listener that saves newer writing on "${kind}" queues behind the save that told it`, async () => {
    const ports = logging();
    const session = createSession(ports);
    const order = [];
    let once = true;
    session.onSave((event) => {
      if (event.kind !== kind || !once) return;
      once = false;
      session.set({ n: 2 });
      order.push(2);
      session.save();
    });
    session.set({ n: 1 });
    order.push(1);
    const first = session.save();
    let firstAnswer = true;
    await answerAll(ports, (call) => {
      if (kind === "failed" && firstAnswer) call.reject(new Error("full"));
      else call.resolve();
      firstAnswer = false;
    });
    assert.equal(await first, kind !== "failed");
    assert.equal(once, false);
    // Storage hears the saves in the order they were asked for, and the
    // newest writing is written last.
    assert.deepEqual(ports.writes, order);
    assert.deepEqual(ports.writes.at(-1), 2);
    assert.equal(session.stored(), session.get());
    assert.equal(session.unsaved(), false);
  });
}

/** Runs `body` with errors thrown on their own collected, not failing the
 *  test run, and returns them. */
const collectingThrown = async (body) => {
  const thrown = [];
  const runner = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  const collect = (error) => thrown.push(error);
  process.on("uncaughtException", collect);
  try {
    await body();
    await settle();
  } finally {
    process.off("uncaughtException", collect);
    for (const listener of runner) process.on("uncaughtException", listener);
  }
  return thrown;
};

for (const kind of ["saving", "saved", "failed"]) {
  test(`a listener that throws on "${kind}" changes no save's result and is thrown on its own`, async () => {
    const ports = logging();
    const session = createSession(ports);
    const told = [];
    const thrown = await collectingThrown(async () => {
      session.onSave((event) => {
        if (event.kind === kind) throw new Error("listener");
      });
      session.onSave((event) => told.push(event.kind));
      session.set({ n: 1 });
      const first = session.save();
      session.set({ n: 2 });
      const second = session.save();
      session.set({ n: 3 });
      const third = session.save();
      // The first fails only for "failed"; it is the newest then only if
      // nothing newer was set, so fail the third instead.
      await answerAll(ports, (call) => call.resolve());
      assert.deepEqual(
        [await first, await second, await third],
        [true, true, true],
      );
      if (kind === "failed") {
        const fourth = session.save();
        await answerAll(ports, (call) => call.reject(new Error("full")));
        assert.equal(await fourth, false);
        assert.equal(session.saveFailure(), "full");
        const fifth = session.save();
        const sixth = session.save();
        await answerAll(ports, (call) => call.resolve());
        assert.deepEqual([await fifth, await sixth], [true, true]);
      }
    });
    assert.deepEqual(
      ports.writes,
      kind === "failed" ? [1, 2, 3, 3, 3, 3] : [1, 2, 3],
    );
    assert.equal(session.stored(), session.get());
    // The other listener heard every event.
    assert.equal(
      told.filter((k) => k === "saving").length,
      kind === "failed" ? 6 : 3,
    );
    assert.ok(thrown.length >= 1);
    assert.ok(thrown.every((e) => e.message === "listener"));
    // The listener's error is never taken for storage's.
    assert.notEqual(session.saveFailure(), "listener");
  });
}

test("a storage function that throws at once: the save resolves false and the queue goes on", async () => {
  let calls = 0;
  const session = createSession({
    track: (_, after) => after,
    save() {
      calls++;
      if (calls === 1) throw new Error("at once");
      return Promise.resolve();
    },
  });
  const heard = listen(session);
  session.set({ n: 1 });
  const first = session.save();
  const second = session.save();
  assert.equal(await first, false);
  assert.equal(await second, true);
  assert.equal(calls, 2);
  assert.deepEqual(
    heard.map((e) => [e.kind, e.message]),
    [
      ["saving", undefined],
      ["saving", undefined],
      ["failed", "at once"],
      ["saved", undefined],
    ],
  );
  assert.equal(session.saveFailure(), "at once");
});

test("the failure message is read when the screen asks, so a later failure before then is the one compared", async () => {
  // As App.tsx's updater: React runs it when it gets to it, which can be
  // after a later save has failed. Then the message shown before stays, and
  // the later failure's own message follows it.
  const answers = [
    () => Promise.reject(new Error("old")),
    () => Promise.resolve(),
    () => Promise.reject(new Error("later")),
  ];
  const session = createSession({
    track: (_, after) => after,
    save: () => answers.shift()(),
  });
  let updater;
  session.onSave((event) => {
    if (event.kind === "saved")
      updater = (message) => (message === session.saveFailure() ? "" : message);
  });
  session.set({ n: 1 });
  assert.equal(await session.save(), false);
  const second = session.save();
  const third = session.save();
  assert.equal(await second, true);
  assert.equal(await third, false);
  assert.equal(session.saveFailure(), "later");
  assert.equal(updater("old"), "old");
  assert.equal(updater("later"), "");
});
