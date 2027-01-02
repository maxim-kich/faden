// Work that waits for a pause in typing (src/core/pause.ts), on a clock the
// tests move by hand.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const { afterPause, PAUSE, LONGEST } = await loadTs("core/pause.ts");

/** A clock whose time moves only when a test says so. */
function fakeClock() {
  let now = 0;
  let next = 1;
  const timers = new Map();
  return {
    now: () => now,
    set(run, ms) {
      const id = next++;
      timers.set(id, { run, at: now + ms });
      return id;
    },
    clear: (id) => timers.delete(id),
    /** Moves the time on by `ms`, running each timer that falls due. */
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!due || due[1].at > end) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = end;
    },
    /** The clock is put back: timers run when they would have. */
    putBack(ms) {
      now -= ms;
      for (const timer of timers.values()) timer.at -= ms;
    },
    pending: () => timers.size,
  };
}

const setUp = () => {
  const clock = fakeClock();
  const runs = [];
  const pause = afterPause(() => runs.push(clock.now()), clock);
  return { clock, runs, pause };
};

test("the pause is half a second, the longest wait two seconds", () => {
  assert.equal(PAUSE, 500);
  assert.equal(LONGEST, 2000);
});

test("a change runs once the pause has passed, not before", () => {
  const { clock, runs, pause } = setUp();
  pause.changed();
  assert.equal(pause.waiting(), true);
  clock.advance(PAUSE - 1);
  assert.deepEqual(runs, []);
  clock.advance(1);
  assert.deepEqual(runs, [PAUSE]);
  assert.equal(pause.waiting(), false);
  assert.equal(clock.pending(), 0);
});

test("each change starts the pause again", () => {
  const { clock, runs, pause } = setUp();
  pause.changed();
  clock.advance(300);
  pause.changed();
  clock.advance(300);
  assert.deepEqual(runs, []);
  clock.advance(200);
  assert.deepEqual(runs, [800]);
});

test("unbroken typing runs at least every two seconds", () => {
  const { clock, runs, pause } = setUp();
  // A key every 100 ms for five seconds.
  for (let t = 0; t < 5000; t += 100) {
    pause.changed();
    clock.advance(100);
  }
  assert.deepEqual(runs, [2000, 4000]);
  // The last keys wait for the pause after them.
  clock.advance(PAUSE);
  assert.deepEqual(runs, [2000, 4000, 4900 + PAUSE]);
});

test("a clock that is put back while somebody types holds nothing up", () => {
  const { clock, runs, pause } = setUp();
  clock.advance(60_000);
  pause.changed();
  clock.advance(100);
  clock.putBack(50_000);
  for (let t = 0; t < 2100; t += 100) {
    pause.changed();
    clock.advance(100);
  }
  assert.deepEqual(runs, [10_100 + LONGEST]);
});

test("the two seconds count from the first change still waiting", () => {
  const { clock, runs, pause } = setUp();
  pause.changed();
  clock.advance(PAUSE);
  assert.deepEqual(runs, [500]);
  // A new run of typing starts its own two seconds.
  for (let t = 0; t < 2500; t += 100) {
    pause.changed();
    clock.advance(100);
  }
  assert.deepEqual(runs, [500, 2500]);
});

test("a flush runs at once and the timer is gone", () => {
  const { clock, runs, pause } = setUp();
  pause.changed();
  clock.advance(100);
  pause.flush();
  assert.deepEqual(runs, [100]);
  assert.equal(pause.waiting(), false);
  assert.equal(clock.pending(), 0);
  clock.advance(5000);
  assert.deepEqual(runs, [100]);
});

test("a flush with nothing waiting does nothing", () => {
  const { clock, runs, pause } = setUp();
  pause.flush();
  pause.changed();
  clock.advance(PAUSE);
  pause.flush();
  assert.deepEqual(runs, [PAUSE]);
});

test("a change made while it runs waits for a pause of its own", () => {
  const clock = fakeClock();
  const runs = [];
  let typeOnce = true;
  const pause = afterPause(() => {
    runs.push(clock.now());
    if (typeOnce) {
      typeOnce = false;
      pause.changed();
    }
  }, clock);
  pause.changed();
  pause.flush();
  assert.deepEqual(runs, [0]);
  assert.equal(pause.waiting(), true);
  clock.advance(PAUSE);
  assert.deepEqual(runs, [0, PAUSE]);
});

test("a run that throws leaves nothing waiting", () => {
  const clock = fakeClock();
  const pause = afterPause(() => {
    throw new Error("broken");
  }, clock);
  pause.changed();
  assert.throws(() => pause.flush(), /broken/);
  assert.equal(pause.waiting(), false);
});

test("cancel forgets the change without running", () => {
  const { clock, runs, pause } = setUp();
  pause.changed();
  pause.cancel();
  clock.advance(5000);
  assert.deepEqual(runs, []);
  assert.equal(pause.waiting(), false);
});

test("the pause and the longest wait can be set", () => {
  const clock = fakeClock();
  const runs = [];
  const pause = afterPause(() => runs.push(clock.now()), clock, {
    pause: 50,
    longest: 120,
  });
  for (let t = 0; t < 200; t += 40) {
    pause.changed();
    clock.advance(40);
  }
  assert.deepEqual(runs, [120]);
});
