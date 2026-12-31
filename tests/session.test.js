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

test("a second save of writing already stored that fails tells nothing", async () => {
  const ports = holding();
  ports.slow = () => new Promise(() => {});
  const session = createSession(ports);
  const heard = listen(session);
  const a = { n: 1 };
  session.set(a);
  const first = session.save();
  const second = session.save();
  await settle();
  ports.calls[0].ok();
  assert.equal(await first, true);
  await settle();
  ports.calls[1].fail(new Error("full"));
  // Storage failed, so the save resolves false, but the writing is stored.
  assert.equal(await second, false);
  assert.equal(session.stored(), a);
  assert.equal(session.unsaved(), false);
  assert.equal(session.saveFailure(), "");
  assert.deepEqual(
    heard.map((e) => e.kind),
    ["saving", "saving", "saved"],
  );
  assert.equal(await session.finishSaves(), true);
});

for (const outcome of ["works", "fails"]) {
  test(`a save of writing already stored tells no Saving…, and when it ${outcome}, ${outcome === "works" ? "only saved" : "nothing"}`, async () => {
    const ports = holding();
    ports.slow = () => new Promise(() => {});
    const session = createSession(ports);
    const a = { n: 1 };
    session.set(a);
    const first = session.save();
    await settle();
    ports.calls[0].ok();
    await first;
    const heard = listen(session);
    const again = session.save();
    // Counted, but not told: the indicator keeps "Saved".
    assert.equal(session.saveCount(), 2);
    assert.deepEqual(heard, []);
    await settle();
    assert.equal(ports.calls[1].w, a);
    if (outcome === "works") ports.calls[1].ok();
    else ports.calls[1].fail(new Error("full"));
    assert.equal(await again, outcome === "works");
    assert.deepEqual(
      heard,
      outcome === "works"
        ? [
            {
              kind: "saved",
              count: 2,
              unsaved: false,
              saveCount: 2,
              saveFailure: "",
            },
          ]
        : [],
    );
    assert.equal(session.stored(), a);
    assert.equal(session.unsaved(), false);
    assert.equal(session.saveFailure(), "");
    assert.equal(await session.finishSaves(), true);
  });
}

test("two saves of the same writing: a failure, then a save that works, is told and then cleared", async () => {
  const ports = holding();
  const session = createSession(ports);
  const heard = listen(session);
  const a = { n: 1 };
  session.set(a);
  const first = session.save();
  const second = session.save();
  await settle();
  ports.calls[0].fail(new Error("full"));
  assert.equal(await first, false);
  assert.equal(session.saveFailure(), "full");
  assert.equal(session.unsaved(), true);
  await settle();
  ports.calls[1].ok();
  assert.equal(await second, true);
  assert.equal(session.unsaved(), false);
  assert.deepEqual(
    heard.map((e) => e.kind),
    ["saving", "saving", "failed", "saved"],
  );
});

test("two saves of the same writing that both fail: the failure is told, and finishing is false", async () => {
  const ports = holding();
  ports.slow = () => new Promise(() => {});
  const session = createSession(ports);
  const heard = listen(session);
  session.set({ n: 1 });
  const first = session.save();
  const second = session.save();
  await settle();
  ports.calls[0].fail(new Error("full"));
  await settle();
  ports.calls[1].fail(new Error("still full"));
  assert.equal(await first, false);
  assert.equal(await second, false);
  assert.equal(session.unsaved(), true);
  assert.equal(session.saveFailure(), "still full");
  assert.deepEqual(
    heard.map((e) => e.kind),
    ["saving", "saving", "failed", "failed"],
  );
  const finishing = session.finishSaves();
  await settle();
  ports.calls[2].fail(new Error("full"));
  assert.equal(await finishing, false);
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
        // Newer writing: a failed save of writing already stored is not told.
        session.set({ n: 4 });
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
      kind === "failed" ? [1, 2, 3, 4, 4, 4] : [1, 2, 3],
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
  // Newer writing: a failed save of writing already stored is not told.
  session.set({ n: 2 });
  const third = session.save();
  assert.equal(await second, true);
  assert.equal(await third, false);
  assert.equal(session.saveFailure(), "later");
  assert.equal(updater("old"), "old");
  assert.equal(updater("later"), "");
});

// Finishing saves. Storage is held as above; the 10-second limit is a promise
// the test resolves; saves to files on disk are promises the test settles.
const finishing = () => {
  const ports = holding();
  let slow;
  let slowAsked = 0;
  ports.slow = () => {
    slowAsked++;
    return new Promise((resolve) => (slow = () => resolve("slow")));
  };
  return {
    ports,
    session: createSession(ports),
    /** Ends the wait, as the 10-second timer does. */
    giveUp: () => slow(),
    slowAsked: () => slowAsked,
  };
};
/** A save to a file on disk that the test ends. */
const fileSave = () => {
  let end;
  const saving = new Promise((resolve, reject) => {
    end = {
      worked: () => resolve(true),
      failed: () => resolve(false),
      threw: () => reject(new Error("disk")),
    };
  });
  return { saving, ...end };
};
/** Whether a promise has settled yet, and how. */
const state = async (promise) => {
  let result = "pending";
  promise.then(
    (v) => (result = v),
    () => (result = "rejected"),
  );
  await settle();
  return result;
};

test("finishing with nothing to save is true, after one pass", async () => {
  const { ports, session, slowAsked } = finishing();
  let passes = 0;
  session.beforeFinish(() => passes++);
  assert.equal(await session.finishSaves(), true);
  assert.equal(passes, 1);
  assert.equal(slowAsked(), 1);
  assert.equal(ports.calls.length, 0);
});

test("finishing runs its first pass in the call, before the limit is asked for", () => {
  const { session, slowAsked } = finishing();
  const order = [];
  session.beforeFinish(() => order.push(`flush, limit asked ${slowAsked()}`));
  session.finishSaves();
  order.push(`returned, limit asked ${slowAsked()}`);
  assert.deepEqual(order, ["flush, limit asked 0", "returned, limit asked 1"]);
});

test("finishing waits for the save under way, and once it worked, rechecks and is true", async () => {
  const { ports, session } = finishing();
  let passes = 0;
  session.beforeFinish(() => passes++);
  session.set({ n: 1 });
  session.save();
  const done = session.finishSaves();
  await settle();
  assert.equal(await state(done), "pending");
  assert.equal(ports.calls.length, 1);
  ports.calls[0].ok();
  await settle();
  // The wait, then a pass that finds nothing left; no save of its own.
  assert.equal(ports.calls.length, 1);
  assert.equal(await done, true);
  assert.equal(passes, 2);
});

test("after its wait, finishing waits for a save asked for meanwhile instead of saving itself", async () => {
  const { ports, session } = finishing();
  session.set({ n: 1 });
  session.save();
  const done = session.finishSaves();
  await settle();
  session.set({ n: 2 });
  session.save();
  ports.calls[0].ok();
  await settle();
  assert.equal(ports.calls.length, 2);
  assert.equal(ports.calls[1].w.n, 2);
  assert.equal(await state(done), "pending");
  ports.calls[1].ok();
  await settle();
  assert.equal(ports.calls.length, 2);
  assert.equal(await done, true);
});

test("after its wait, finishing saves the newest writing itself when nothing else will", async () => {
  // As when the save under way fails: nothing newer is queued.
  const { ports, session } = finishing();
  session.set({ n: 1 });
  session.save();
  const done = session.finishSaves();
  await settle();
  ports.calls[0].fail(new Error("full"));
  await settle();
  assert.equal(ports.calls.length, 2);
  assert.equal(ports.calls[1].w.n, 1);
  ports.calls[1].ok();
  assert.equal(await done, true);
  assert.equal(session.unsaved(), false);
});

test("after its wait, finishing saves writing set without a save, as a render not yet run leaves it", async () => {
  const { ports, session } = finishing();
  session.set({ n: 1 });
  session.save();
  const done = session.finishSaves();
  await settle();
  session.set({ n: 2 });
  ports.calls[0].ok();
  await settle();
  assert.equal(ports.calls.length, 2);
  assert.equal(ports.calls[1].w.n, 2);
  ports.calls[1].ok();
  assert.equal(await done, true);
});

test("finishing is false when its own save of the newest writing fails", async () => {
  const { ports, session } = finishing();
  session.set({ n: 1 });
  const done = session.finishSaves();
  await settle();
  // Nothing was queued: its first wait is on the settled queue, then it saves.
  assert.equal(ports.calls.length, 1);
  ports.calls[0].fail(new Error("full"));
  assert.equal(await done, false);
  assert.equal(ports.calls.length, 1);
});

test("finishing goes on when its own save fails after newer writing came, and saves that", async () => {
  const { ports, session } = finishing();
  session.set({ n: 1 });
  const done = session.finishSaves();
  await settle();
  session.set({ n: 2 });
  ports.calls[0].fail(new Error("full"));
  await settle();
  assert.equal(ports.calls.length, 2);
  assert.equal(ports.calls[1].w.n, 2);
  ports.calls[1].ok();
  assert.equal(await done, true);
});

test("finishing waits for saves to files on disk, also one begun while it waits", async () => {
  const { session } = finishing();
  const first = fileSave();
  session.trackFileSave(first.saving, "essay");
  assert.deepEqual([...session.fileSaves().values()], ["essay"]);
  const done = session.finishSaves();
  await settle();
  const second = fileSave();
  session.trackFileSave(second.saving);
  first.worked();
  await settle();
  assert.equal(await state(done), "pending");
  assert.deepEqual([...session.fileSaves().values()], [undefined]);
  second.worked();
  assert.equal(await done, true);
  assert.equal(session.fileSaves().size, 0);
  assert.equal(session.fileFailures(), 0);
});

test("finishing waits for the app's saves before saves to files on disk, rechecking between", async () => {
  const { ports, session } = finishing();
  const passes = [];
  session.beforeFinish(() => passes.push(session.unsaved()));
  const file = fileSave();
  session.trackFileSave(file.saving);
  session.set({ n: 1 });
  session.save();
  const done = session.finishSaves();
  await settle();
  file.worked();
  await settle();
  // The file save is done, but the app's save is what is waited for.
  assert.equal(await state(done), "pending");
  ports.calls[0].ok();
  assert.equal(await done, true);
  assert.deepEqual(passes, [true, false]);
});

for (const how of ["resolves false", "rejects"])
  test(`a save to a file on disk that ${how} while finishing waits makes it false`, async () => {
    const { session } = finishing();
    const file = fileSave();
    session.trackFileSave(file.saving);
    const done = session.finishSaves();
    await settle();
    if (how === "rejects") file.threw();
    else file.failed();
    assert.equal(await done, false);
    assert.equal(session.fileFailures(), 1);
    assert.equal(session.fileSaves().size, 0);
  });

test("a save to a file on disk that failed before finishing began counts only against an earlier baseline", async () => {
  const { session } = finishing();
  const file = fileSave();
  session.trackFileSave(file.saving);
  file.failed();
  await settle();
  assert.equal(session.fileFailures(), 1);
  // The baseline is the failures counted when finishing is asked for.
  assert.equal(await session.finishSaves(), true);
  // Given an earlier baseline, as closing again does, it is false at once.
  assert.equal(await session.finishSaves(0), false);
  assert.equal(await session.finishSaves(1), true);
});

test("a save to a file on disk that fails while the app's save is waited for makes the next pass false", async () => {
  const { ports, session } = finishing();
  session.set({ n: 1 });
  session.save();
  const file = fileSave();
  session.trackFileSave(file.saving);
  const done = session.finishSaves();
  await settle();
  file.failed();
  await settle();
  ports.calls[0].ok();
  assert.equal(await done, false);
});

test("the limit answers slow, and finishing goes on after it and can still finish", async () => {
  const { ports, session, giveUp } = finishing();
  let passes = 0;
  session.beforeFinish(() => passes++);
  session.set({ n: 1 });
  session.save();
  const done = session.finishSaves();
  await settle();
  giveUp();
  assert.equal(await done, "slow");
  // Not cancelled: the loop is still waiting. It tries the failed save
  // again in the same pass, then runs the pass that finds nothing left.
  ports.calls[0].fail(new Error("full"));
  await settle();
  assert.equal(ports.calls.length, 2);
  assert.equal(passes, 1);
  ports.calls[1].ok();
  await settle();
  assert.equal(passes, 2);
  assert.equal(ports.calls.length, 2);
  assert.equal(session.unsaved(), false);
  assert.equal(session.stored().n, 1);
});

test("the limit only wins while the loop is still going", async () => {
  const { session, giveUp } = finishing();
  const done = session.finishSaves();
  assert.equal(await done, true);
  giveUp();
  assert.equal(await done, true);
});

test("each finishing asks for its own limit", async () => {
  const { session, slowAsked } = finishing();
  await session.finishSaves();
  await session.finishSaves();
  assert.equal(slowAsked(), 2);
});

test("the functions registered to run before finishing run on every pass, first in each", async () => {
  const { ports, session } = finishing();
  const order = [];
  session.beforeFinish(() => order.push("first"));
  session.beforeFinish(() => order.push("second"));
  session.set({ n: 1 });
  session.save();
  const done = session.finishSaves();
  order.push("returned");
  await settle();
  ports.calls[0].ok();
  await done;
  assert.deepEqual(order, ["first", "second", "returned", "first", "second"]);
});

test("writing a registered function sets on a later pass is saved before finishing ends", async () => {
  // As Settings' held-back edit, flushed on each pass.
  const { ports, session } = finishing();
  let held = null;
  session.beforeFinish(() => {
    if (!held) return;
    session.set(held);
    held = null;
  });
  session.set({ n: 1 });
  session.save();
  const done = session.finishSaves();
  await settle();
  held = { n: 2 };
  ports.calls[0].ok();
  await settle();
  // The second pass set it; finishing saves it itself, as no render will.
  assert.equal(ports.calls.length, 2);
  assert.equal(ports.calls[1].w.n, 2);
  assert.equal(await state(done), "pending");
  ports.calls[1].ok();
  assert.equal(await done, true);
});

test("with nothing registered, finishing works as with a function that does nothing", async () => {
  const { session } = finishing();
  const stop = session.beforeFinish(() => {
    throw new Error("not called");
  });
  stop();
  assert.equal(await session.finishSaves(), true);
});

test("a registered function that throws makes that finishing false, after the others ran, and is thrown on its own", async () => {
  const { ports, session } = finishing();
  const after = [];
  let fail = true;
  let results;
  const thrown = await collectingThrown(async () => {
    session.beforeFinish(() => {
      if (fail) throw new Error("flush");
    });
    session.beforeFinish(() => after.push(session.unsaved()));
    session.set({ n: 1 });
    const saving = session.save();
    // False at once, without waiting for the save under way.
    const first = await state(session.finishSaves());
    // The save chain is untouched: the save under way still lands.
    await settle();
    ports.calls[0].ok();
    const saved = await saving;
    // With the function working again, the next finishing is true.
    fail = false;
    const second = await session.finishSaves();
    results = [first, saved, second];
  });
  assert.deepEqual(results, [false, true, true]);
  assert.deepEqual(after, [true, false]);
  assert.equal(ports.calls.length, 1);
  assert.equal(session.unsaved(), false);
  assert.equal(thrown.length, 1);
  assert.equal(thrown[0].message, "flush");
  assert.equal(session.saveFailure(), "");
});

test("a registered function that throws on a later pass makes finishing false then", async () => {
  const { ports, session } = finishing();
  let passes = 0;
  let result;
  const thrown = await collectingThrown(async () => {
    session.beforeFinish(() => {
      if (++passes === 2) throw new Error("flush");
    });
    session.set({ n: 1 });
    session.save();
    const done = session.finishSaves();
    await settle();
    ports.calls[0].ok();
    result = await done;
  });
  assert.equal(result, false);
  assert.equal(passes, 2);
  assert.equal(thrown.length, 1);
});

test("a registered function that finishes saves itself doesn't run the registered functions again", async () => {
  const { session } = finishing();
  let calls = 0;
  let inner;
  session.beforeFinish(() => {
    calls++;
    if (calls === 1) inner = session.finishSaves();
  });
  assert.equal(await session.finishSaves(), true);
  assert.equal(await inner, true);
  // Once for the outer pass; the nested one is covered by it.
  assert.equal(calls, 1);
});

test("a registered function's promise is not waited for", async () => {
  const { session } = finishing();
  session.beforeFinish(() => new Promise(() => {}));
  assert.equal(await session.finishSaves(), true);
});

test("a save listener that throws during finishing doesn't stop it", async () => {
  const { ports, session } = finishing();
  let result;
  const thrown = await collectingThrown(async () => {
    session.onSave(() => {
      throw new Error("listener");
    });
    session.set({ n: 1 });
    const done = session.finishSaves();
    await settle();
    ports.calls[0].ok();
    result = await done;
  });
  assert.equal(result, true);
  assert.ok(thrown.length >= 1);
});

test("a file save is tracked under its own finishing promise, with its handle, until it ends", async () => {
  const { session } = finishing();
  const file = fileSave();
  session.trackFileSave(file.saving, "h");
  const [tracked] = session.fileSaves().keys();
  assert.notEqual(tracked, file.saving);
  assert.equal(session.fileSaves().get(tracked), "h");
  file.worked();
  assert.equal(await tracked, undefined);
  assert.equal(session.fileSaves().size, 0);
  assert.equal(session.fileFailures(), 0);
});

test("finishing and file tracking work when taken off the session", async () => {
  const { session } = finishing();
  const { finishSaves, trackFileSave, beforeFinish } = session;
  let passes = 0;
  beforeFinish(() => passes++);
  const file = fileSave();
  trackFileSave(file.saving);
  const done = finishSaves();
  file.worked();
  assert.equal(await done, true);
  assert.equal(passes, 2);
});

// Typing held until a pause (`hold`): the editor's text is the newest
// writing until the edit is applied.
const typed = (session, text) => () => session.set((w) => ({ ...w, text }));

test("a held edit counts as unsaved and waiting until it is applied", () => {
  const session = createSession(counting());
  const w = { text: "a" };
  session.set(w);
  assert.equal(session.waiting(), false);
  const release = session.hold(typed(session, "ab"));
  assert.equal(session.unsaved(), true);
  assert.equal(session.waiting(), true);
  // Reading isn't applying: only flush and changes do.
  assert.equal(session.get(), w);
  release();
  assert.equal(session.waiting(), false);
  assert.equal(session.get(), w);
});

test("flush applies a held edit once, and then nothing", () => {
  const session = createSession(counting());
  session.set({ text: "a" });
  let applied = 0;
  session.hold(() => {
    applied++;
    typed(session, "ab")();
  });
  session.flush();
  session.flush();
  assert.equal(applied, 1);
  assert.deepEqual(session.get(), { text: "ab" });
  assert.equal(session.waiting(), false);
});

test("a change applies the held edit first and builds on it", () => {
  const session = createSession(counting());
  session.set({ text: "a", title: "One" });
  session.hold(typed(session, "ab"));
  session.set((w) => ({ ...w, title: "Two" }));
  assert.deepEqual(session.get(), { text: "ab", title: "Two" });
  assert.equal(session.waiting(), false);
});

test("finishing applies a held edit and saves it", async () => {
  const { ports, session } = finishing();
  session.set({ text: "a" });
  session.save();
  await settle();
  ports.calls[0].ok();
  await settle();
  session.hold(typed(session, "ab"));
  const done = session.finishSaves();
  await settle();
  assert.deepEqual(ports.calls[1].w, { text: "ab" });
  ports.calls[1].ok();
  assert.equal(await done, true);
  assert.equal(session.unsaved(), false);
});

test("flushAll applies held edits and runs the finishing functions", () => {
  const session = createSession(counting());
  session.set({ text: "a" });
  const order = [];
  session.beforeFinish(() => order.push("settings"));
  session.hold(() => {
    order.push("typing");
    typed(session, "ab")();
  });
  assert.equal(session.flushAll(), true);
  assert.deepEqual(order, ["typing", "settings"]);
  assert.deepEqual(session.get(), { text: "ab" });
});

test("a finishing function's waiting counts as waiting, not as unsaved", () => {
  const session = createSession(counting());
  session.set({ text: "a" });
  session.save();
  let held = true;
  session.beforeFinish(
    () => (held = false),
    () => held,
  );
  assert.equal(session.waiting(), true);
  session.flushAll();
  assert.equal(session.waiting(), false);
});

test("a held edit that throws doesn't stop the others, and is thrown on its own", async () => {
  const session = createSession(counting());
  session.set({ text: "a" });
  let ok;
  const thrown = await collectingThrown(async () => {
    session.hold(() => {
      throw new Error("broken");
    });
    session.hold(typed(session, "ab"));
    ok = session.flushAll();
  });
  assert.equal(ok, false);
  assert.deepEqual(session.get(), { text: "ab" });
  assert.deepEqual(
    thrown.map((e) => e.message),
    ["broken"],
  );
});

test("a failed save with typing held meanwhile tells no failure, and finishing saves the typing", async () => {
  const { ports, session } = finishing();
  const heard = listen(session);
  session.set({ text: "a" });
  const done = session.finishSaves();
  await settle();
  session.hold(() => session.set((w) => ({ ...w, text: "ab" })));
  ports.calls[0].fail(new Error("disk"));
  await settle();
  assert.equal(
    heard.some((e) => e.kind === "failed"),
    false,
  );
  assert.deepEqual(ports.calls[1].w, { text: "ab" });
  ports.calls[1].ok();
  assert.equal(await done, true);
});

// Exchanging the stored writing for one worked out from it (`exchange`).
const stored = async (text = "a") => {
  const ports = holding();
  const session = createSession(ports);
  session.set({ text });
  session.save();
  await settle();
  ports.calls[0].ok();
  await settle();
  return { ports, session, before: session.get() };
};
const free = () => true;
const show = (tell) => tell();

test("an exchange is in place and shown at once, not counted as words, and saved", async () => {
  const { ports, session, before } = await stored();
  let tracked = 0;
  ports.track = (_, after) => (tracked++, after);
  const heard = listen(session);
  const seen = [];
  session.subscribe(() => seen.push(session.get()));
  const after = { text: "b" };
  const given = [];
  const done = session.exchange(before, after, free, (tell, ...change) => {
    given.push(...change);
    assert.deepEqual(seen, []);
    tell();
  });
  // All before anything else can run.
  assert.equal(session.get(), after);
  assert.deepEqual(seen, [after]);
  assert.deepEqual(given, [before, after]);
  assert.equal(session.unsaved(), true);
  await settle();
  assert.equal(ports.calls[1].w, after);
  ports.calls[1].ok();
  assert.equal(await done, true);
  assert.equal(session.unsaved(), false);
  assert.equal(tracked, 0);
  assert.deepEqual(
    heard.map((e) => e.kind),
    ["saving", "saved"],
  );
});

for (const [when, act] of [
  ["something was typed since", (s) => s.set({ text: "a!" })],
  [
    "something was typed and saved since",
    async (s, ports) => {
      s.set({ text: "a!" });
      s.save();
      await settle();
      ports.calls[1].ok();
      await settle();
      assert.equal(s.unsaved(), false);
    },
  ],
  [
    "something typed is being saved",
    async (s) => {
      s.set({ text: "a!" });
      s.save();
      await settle();
    },
  ],
  [
    "a save was refused",
    async (s, ports) => {
      s.set({ text: "a!" });
      s.save();
      await settle();
      ports.calls[1].fail(new Error("disk"));
      await settle();
    },
  ],
  [
    "typing is held",
    (s) => void s.hold(() => assert.fail("applied by an exchange")),
  ],
  [
    "Settings or dictation hold something back",
    (s) =>
      void s.beforeFinish(
        () => assert.fail("run by an exchange"),
        () => true,
      ),
  ],
  ["the page is in the middle of something", () => () => false],
])
  test(`nothing is exchanged when ${when}`, async () => {
    const { ports, session, before } = await stored();
    const ready = (await act(session, ports)) ?? free;
    const kept = session.get();
    const saves = session.saveCount();
    // Also from the newest writing, while that isn't stored.
    for (const from of session.unsaved() ? [before, kept] : [before])
      assert.equal(
        session.exchange(from, { text: "b" }, ready, () =>
          assert.fail("shown"),
        ),
        null,
      );
    assert.equal(session.get(), kept);
    assert.equal(session.saveCount(), saves);
  });

for (const [how, type] of [
  [
    "applied",
    (s) => {
      s.set((w) => ({ text: w.text + "!" }));
      s.save();
    },
  ],
  [
    "held until a pause",
    (s) =>
      void s.hold(() => {
        s.set((w) => ({ text: w.text + "!" }));
        s.save();
      }),
  ],
])
  for (const works of [true, false])
    test(`typing during an exchange's save, ${how}, builds on it and stays, when the save ${works ? "works" : "is refused"}`, async () => {
      const { ports, session, before } = await stored();
      const heard = listen(session);
      const done = session.exchange(before, { text: "b" }, free, show);
      await settle();
      type(session);
      if (works) ports.calls[1].ok();
      else ports.calls[1].fail(new Error("disk"));
      assert.equal(await done, works);
      // The typing has a save of its own, which tells how it went.
      assert.equal(
        heard.some((e) => e.kind === "failed"),
        false,
      );
      assert.equal(session.unsaved(), true);
      session.flush();
      assert.deepEqual(session.get(), { text: "b!" });
      await settle();
      assert.deepEqual(ports.calls[2].w, { text: "b!" });
      ports.calls[2].ok();
      await settle();
      assert.equal(session.unsaved(), false);
    });

for (const works of [true, false])
  test(`the writer taking an exchange back during its save has the last word, when the save ${works ? "works" : "is refused"}`, async () => {
    const { ports, session, before } = await stored();
    const done = session.exchange(before, { text: "b" }, free, show);
    await settle();
    session.set({ text: "a" });
    session.save();
    if (works) ports.calls[1].ok();
    else ports.calls[1].fail(new Error("disk"));
    assert.equal(await done, works);
    assert.deepEqual(session.get(), { text: "a" });
    await settle();
    assert.deepEqual(ports.calls[2].w, { text: "a" });
    ports.calls[2].ok();
    await settle();
    assert.equal(session.unsaved(), false);
  });

test("without room, an exchange stays as unsaved writing, no second one is made, and the next save that works stores it", async () => {
  const { ports, session, before } = await stored();
  const heard = listen(session);
  const after = { text: "b" };
  const done = session.exchange(before, after, free, show);
  await settle();
  ports.calls[1].fail(new Error("no room"));
  assert.equal(await done, false);
  assert.equal(session.get(), after);
  assert.equal(session.unsaved(), true);
  assert.deepEqual(
    heard.map((e) => [e.kind, e.message]),
    [
      ["saving", undefined],
      ["failed", "no room"],
    ],
  );
  // The next round starts from either writing: nothing on the page moves.
  for (const from of [before, after])
    assert.equal(session.exchange(from, { text: "c" }, free, show), null);
  assert.equal(session.get(), after);
  // The page going tries once more, and says so if it fails again.
  ports.slow = () => new Promise(() => {});
  const closing = session.finishSaves();
  await settle();
  ports.calls[2].fail(new Error("no room"));
  assert.equal(await closing, false);
  assert.equal(session.get(), after);
  session.set((w) => ({ text: w.text + "!" }));
  session.save();
  await settle();
  ports.calls[3].ok();
  await settle();
  assert.equal(session.unsaved(), false);
  assert.notEqual(
    session.exchange(session.get(), { text: "c" }, free, show),
    null,
  );
});

test("an exchange that couldn't be saved is taken back: that it failed is over", async () => {
  const { ports, session, before } = await stored();
  const heard = listen(session);
  const done = session.exchange(before, { text: "b" }, free, show);
  await settle();
  ports.calls[1].fail(new Error("no room"));
  assert.equal(await done, false);
  assert.equal(await session.adopt(async () => () => before), "adopted");
  assert.equal(session.get(), before);
  assert.equal(session.unsaved(), false);
  assert.deepEqual(
    heard.map((e) => e.kind),
    ["saving", "failed", "saved"],
  );
  // One over saved writing tells nothing.
  heard.length = 0;
  await session.adopt(async () => () => ({ text: "c" }));
  assert.deepEqual(heard, []);
});

test("an exchange during a take-over from another tab stops the take-over", async () => {
  const { ports, session, before } = await stored();
  let found;
  const adopting = session.adopt(() => new Promise((r) => (found = r)));
  await settle();
  const after = { text: "b" };
  const done = session.exchange(before, after, free, show);
  found(() => assert.fail("taken over"));
  assert.equal(await adopting, "later");
  await settle();
  ports.calls[1].ok();
  assert.equal(await done, true);
  assert.equal(session.get(), after);
});

test("what `ready` does itself is seen: nothing goes over it", async () => {
  for (const act of [
    (s) => s.set({ text: "typed" }),
    (s) => void s.hold(() => s.set({ text: "typed" })),
  ]) {
    const { session, before } = await stored();
    const ready = () => (act(session), true);
    assert.equal(session.exchange(before, { text: "b" }, ready, show), null);
    session.flush();
    assert.deepEqual(session.get(), { text: "typed" });
    // Likewise as another tab's writing is taken over.
    const other = await stored();
    const adopting = other.session.adopt(
      async () => () => assert.fail("taken over"),
      () => (act(other.session), true),
    );
    assert.equal(await adopting, "later");
    other.session.flush();
    assert.deepEqual(other.session.get(), { text: "typed" });
  }
});

test("an exchange is saved whatever showing it does, and says how its own save went", async () => {
  const { ports, session, before } = await stored();
  const after = { text: "b" };
  assert.throws(
    () =>
      session.exchange(before, after, free, () => {
        throw new Error("page");
      }),
    { message: "page" },
  );
  await settle();
  assert.equal(ports.calls[1].w, after);
  ports.calls[1].ok();
  await settle();
  assert.equal(session.unsaved(), false);
  // Showing it changes the writing.
  const next = { text: "c" };
  const done = session.exchange(after, next, free, (tell) => {
    tell();
    session.set((w) => ({ text: w.text + "!" }));
    session.save();
  });
  await settle();
  assert.equal(ports.calls[2].w, next);
  ports.calls[2].ok();
  assert.equal(await done, true);
  assert.equal(session.unsaved(), true);
  await settle();
  assert.deepEqual(ports.calls[3].w, { text: "c!" });
  ports.calls[3].fail(new Error("disk"));
  await settle();
  assert.deepEqual(session.get(), { text: "c!" });
});
