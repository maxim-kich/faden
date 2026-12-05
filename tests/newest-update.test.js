// What a press of Update moves to, and when the page may reload. The
// stand-ins change a worker's slot in the registration, its state and the
// page's controller at separate moments, as browsers do.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
const {
  newestWaiting,
  takeOver,
  activeBuild,
  movedOn,
  NEWEST_WAIT,
  TAKE_OVER_WAIT,
  WHICH_VERSION,
} = await loadTs("platform/newestUpdate.ts");

/** An event target that can say how many listeners it still holds. */
class Target {
  listeners = new Set();
  addEventListener(type, listener, options) {
    const entry = { type, listener };
    this.listeners.add(entry);
    options?.signal?.addEventListener("abort", () =>
      this.listeners.delete(entry),
    );
  }
  removeEventListener(type, listener) {
    for (const entry of this.listeners)
      if (entry.type === type && entry.listener === listener)
        this.listeners.delete(entry);
  }
  fire(type) {
    for (const entry of [...this.listeners])
      if (entry.type === type) entry.listener();
  }
}

const later = (ms = 1) => new Promise((done) => setTimeout(done, ms));

function worker(name, state) {
  const w = new Target();
  w.name = name;
  w.state = state;
  w.messages = [];
  w.become = (next) => {
    w.state = next;
    w.fire("statechange");
  };
  w.postMessage = (message, ports) => {
    w.messages.push(message);
    w.onMessage?.(message, ports);
  };
  return w;
}

/** A page whose controller is `controller`, the registration's active one. */
function browser({
  controller = worker("A", "activated"),
  waiting = null,
} = {}) {
  const reg = new Target();
  reg.installing = null;
  reg.waiting = waiting;
  reg.active = controller;
  reg.checks = 0;
  reg.answer = async () => {};
  reg.update = () => {
    reg.checks++;
    return reg.answer(reg);
  };
  const container = new Target();
  container.controller = controller;
  const b = {
    reg,
    container,
    /** A new worker found by a check: in the installing slot. */
    found(name) {
      const fresh = worker(name, "installing");
      reg.installing = fresh;
      reg.fire("updatefound");
      return fresh;
    },
    /**
     * It installed, in the order the specification gives: the waiting one
     * turns redundant, then the slots swap, then the new one's state.
     */
    async installed(fresh) {
      reg.waiting?.become("redundant");
      await later();
      reg.waiting = fresh;
      reg.installing = null;
      await later();
      fresh.become("installed");
    },
    failed(fresh) {
      reg.installing = null;
      fresh.become("redundant");
    },
    /** It takes over: slot, then state, then this page's controller. */
    async activate(w, { delay = 1 } = {}) {
      await later(delay);
      if (reg.waiting === w) reg.waiting = null;
      const before = reg.active;
      reg.active = w;
      await later();
      w.become("activating");
      await later();
      container.controller = w;
      container.fire("controllerchange");
      await later();
      before?.become("redundant");
      w.become("activated");
    },
    move(w, { wait = 200, send = (w) => void b.activate(w) } = {}) {
      return takeOver({
        container,
        registration: reg,
        worker: w,
        send: (target) => {
          target.postMessage("margin:activate");
          send(target);
        },
        wait,
      });
    },
    leftover(...more) {
      return [reg, container, reg.active, ...more].reduce(
        (sum, t) => sum + (t?.listeners.size ?? 0),
        0,
      );
    },
  };
  return b;
}

test("the limits are a few seconds", () => {
  assert.ok(NEWEST_WAIT >= 2000 && NEWEST_WAIT <= 10000);
  assert.ok(TAKE_OVER_WAIT >= 2000 && TAKE_OVER_WAIT <= 10000);
});

// 1. Picking the newest installed worker.

test("nothing newer: the one already waiting", async () => {
  const b = browser({ waiting: worker("B", "installed") });
  assert.equal((await newestWaiting(b.reg, true, 1000)).name, "B");
  assert.equal(b.reg.checks, 1);
});

test("a newer version installs and replaces the waiting one: the newer one", async () => {
  const old = worker("B", "installed");
  const b = browser({ waiting: old });
  let fresh;
  b.reg.answer = async () => {
    fresh = b.found("C");
    void later(5).then(() => b.installed(fresh));
  };
  assert.equal((await newestWaiting(b.reg, true, 1000)).name, "C");
  assert.equal(b.leftover(old, fresh), 0);
});

test("the old waiting worker turns redundant before the slots swap: the newer one", async () => {
  const old = worker("B", "installed");
  const b = browser({ waiting: old });
  b.reg.answer = async () => {
    const fresh = b.found("C");
    void later(5).then(() => {
      old.become("redundant");
      // The waiting slot still shows the old one, the installing slot the
      // new one, which reports installed first.
      fresh.become("installed");
    });
  };
  assert.equal((await newestWaiting(b.reg, true, 1000)).name, "C");
});

test("a newer version that fails to install: the one already waiting", async () => {
  const b = browser({ waiting: worker("B", "installed") });
  b.reg.answer = async () => {
    const fresh = b.found("C");
    void later(5).then(() => b.failed(fresh));
  };
  assert.equal((await newestWaiting(b.reg, true, 1000)).name, "B");
});

test("a failed install that rejects the check itself: the one already waiting", async () => {
  const b = browser({ waiting: worker("B", "installed") });
  b.reg.answer = async () => {
    b.failed(b.found("C"));
    throw new TypeError("install failed");
  };
  assert.equal((await newestWaiting(b.reg, true, 1000)).name, "B");
});

test("the server can't be reached: the one already waiting", async () => {
  const b = browser({ waiting: worker("B", "installed") });
  b.reg.answer = () => Promise.reject(new TypeError("Failed to fetch"));
  assert.equal((await newestWaiting(b.reg, true, 1000)).name, "B");
});

test("offline: the one already waiting, without asking", async () => {
  const b = browser({ waiting: worker("B", "installed") });
  assert.equal((await newestWaiting(b.reg, false, 1000)).name, "B");
  assert.equal(b.reg.checks, 0);
});

test("no answer in time: the one already waiting, at the limit, with no listener left", async () => {
  const old = worker("B", "installed");
  const b = browser({ waiting: old });
  b.reg.answer = () => new Promise(() => {});
  const start = Date.now();
  assert.equal(await newestWaiting(b.reg, true, 50), old);
  assert.ok(Date.now() - start < 1000);
  assert.equal(b.leftover(old), 0);
});

test("a newer version still installing at the limit: the one already waiting, with no listener left", async () => {
  const old = worker("B", "installed");
  const b = browser({ waiting: old });
  let fresh;
  b.reg.answer = async () => void (fresh = b.found("C"));
  assert.equal(await newestWaiting(b.reg, true, 50), old);
  assert.equal(b.leftover(old, fresh), 0);
});

test("a version already installing when Update is pressed is waited for", async () => {
  const b = browser({ waiting: worker("B", "installed") });
  const fresh = b.found("C");
  void later(5).then(() => b.installed(fresh));
  assert.equal((await newestWaiting(b.reg, true, 1000)).name, "C");
});

test("the waiting slot still shows a worker that was replaced: not picked", async () => {
  const b = browser({ waiting: worker("B", "redundant") });
  assert.equal(await newestWaiting(b.reg, true, 1000), null);
});

test("the waiting slot shows a worker another tab is activating: not picked", async () => {
  const b = browser({ waiting: worker("B", "activating") });
  assert.equal(await newestWaiting(b.reg, true, 1000), null);
});

// 2. Taking over: the picked worker is active and controls this page.

test("the picked worker takes over: true once it is active and the controller", async () => {
  const w = worker("B", "installed");
  const b = browser({ waiting: w });
  assert.equal(await b.move(w), true);
  assert.deepEqual(w.messages, ["margin:activate"]);
  assert.equal(b.reg.active, w);
  assert.equal(b.container.controller, w);
  assert.equal(b.leftover(w), 0);
});

test("first claimed between start-up and load, with B waiting: B is asked, and true only once B controls the page", async () => {
  // The page started uncontrolled; the first version claimed it later.
  const b = browser({ controller: null, waiting: null });
  const first = worker("A", "activated");
  b.reg.active = first;
  b.container.controller = first;
  const w = worker("B", "installed");
  b.reg.waiting = w;
  const picked = await newestWaiting(b.reg, true, 1000);
  assert.equal(picked, w);
  assert.equal(await b.move(picked), true);
  assert.deepEqual(w.messages, ["margin:activate"]);
  assert.equal(b.container.controller, w);
});

test("another tab has moved the site on to B while C waits: C is asked, not taken as done", async () => {
  // This page runs A; another tab activated B, which now controls it too.
  const pageRuns = worker("A", "redundant");
  const b = browser({ controller: worker("B", "activated") });
  const c = worker("C", "installed");
  b.reg.waiting = c;
  assert.notEqual(b.container.controller, pageRuns);
  const picked = await newestWaiting(b.reg, true, 1000);
  assert.equal(picked, c);
  assert.equal(await b.move(picked), true);
  assert.deepEqual(c.messages, ["margin:activate"]);
  assert.equal(b.reg.active, c);
});

test("the controller changes, but to another worker: not done", async () => {
  const w = worker("C", "installed");
  const b = browser({ waiting: w });
  const other = worker("B", "activated");
  assert.equal(
    await b.move(w, {
      wait: 50,
      send: () => {
        b.reg.active = other;
        b.container.controller = other;
        b.container.fire("controllerchange");
      },
    }),
    false,
  );
});

test("the slot changes before the controller: true only once both have", async () => {
  const w = worker("B", "installed");
  const b = browser({ waiting: w });
  let seenAt = null;
  const result = b.move(w, {
    send: async (w) => {
      b.reg.active = w;
      w.become("activating");
      seenAt = "slot";
      await later(20);
      b.container.controller = w;
      seenAt = "controller";
      b.container.fire("controllerchange");
    },
  });
  assert.equal(await result, true);
  assert.equal(seenAt, "controller");
});

test("activation that takes longer than the limit: false, so the page stays, with no listener left", async () => {
  const w = worker("B", "installed");
  const b = browser({ waiting: w });
  const start = Date.now();
  assert.equal(
    await b.move(w, {
      wait: 50,
      send: (w) => void b.activate(w, { delay: 200 }),
    }),
    false,
  );
  assert.ok(Date.now() - start < 180);
  assert.equal(b.leftover(w), 0);
});

test("the picked worker turns redundant while asked: false at once", async () => {
  const w = worker("B", "installed");
  const b = browser({ waiting: w });
  const start = Date.now();
  assert.equal(
    await b.move(w, {
      wait: 1000,
      send: (w) => void later(5).then(() => w.become("redundant")),
    }),
    false,
  );
  assert.ok(Date.now() - start < 500);
  assert.equal(b.leftover(w), 0);
});

test("a send that throws: rejects, with no listener left and nothing pending", async () => {
  const w = worker("B", "installed");
  const b = browser({ waiting: w });
  const start = Date.now();
  await assert.rejects(
    b.move(w, {
      wait: 1000,
      send: () => {
        throw new Error("couldn't post");
      },
    }),
    /couldn't post/,
  );
  assert.ok(Date.now() - start < 500);
  assert.equal(b.leftover(w), 0);
});

// 3. Nothing to pick: which version the active worker runs.

test("the active worker says which version it runs", async () => {
  const w = worker("B", "activated");
  w.onMessage = (message, [port]) => {
    if (message === WHICH_VERSION) port.postMessage("b-build");
  };
  assert.equal(await activeBuild(w, 1000), "b-build");
});

test("an active worker that doesn't say: null at the limit", async () => {
  const w = worker("B", "activated");
  const start = Date.now();
  assert.equal(await activeBuild(w, 50), null);
  assert.ok(Date.now() - start < 1000);
});

test("no active worker: null", async () => {
  assert.equal(await activeBuild(null, 50), null);
});

// With nothing to pick: has the site moved on from this page's version?

/** An active worker answering `build`, or never (an older worker). */
function answering(build) {
  const w = worker("active", "activated");
  w.onMessage = (message, [port]) => {
    if (message === WHICH_VERSION && build !== undefined)
      port.postMessage(build);
  };
  return w;
}
const site = ({ active, controller = active, original }) =>
  movedOn({
    registration: { active },
    container: { controller },
    original,
    ownBuild: "a-build",
    wait: 50,
  });

test("the active worker runs another version: moved on", async () => {
  const active = answering("b-build");
  assert.equal(
    await site({ active, original: worker("A", "redundant") }),
    "moved",
  );
});

test("the active worker runs this page's version: nothing to update to", async () => {
  const active = answering("a-build");
  assert.equal(await site({ active, original: active }), "current");
});

test("an older active worker that can't say, which took over this page after it started: moved on", async () => {
  // A rollback to a version from before the question: it took over late.
  const active = answering(undefined);
  const start = Date.now();
  assert.equal(
    await site({ active, original: worker("A", "redundant") }),
    "moved",
  );
  assert.ok(Date.now() - start < 1000);
});

test("an older active worker that can't say, still the one this page started with: nothing to update to", async () => {
  const active = answering(undefined);
  assert.equal(await site({ active, original: active }), "current");
});
