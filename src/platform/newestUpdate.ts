// What a press of Update does, in three steps:
// 1. newestWaiting: ask the server for its newest version, wait a few
//    seconds for it to install, and pick the newest installed worker.
// 2. takeOver: ask that worker to take over, and wait until it is the
//    registration's active worker and controls this page.
// 3. movedOn: with no worker to pick, the page reloads only if the site has
//    moved on from this page's version already (another tab updated).
// The browser shows a worker's slot (installing, waiting, active), its state
// and the page's controller as separate values that change at separate
// moments: each is read when it is used, and a worker is picked by its state.

/**
 * How long a press of Update waits for the server's newest version before it
 * picks from what is installed already: long enough for the check and a
 * download on a fair connection, short enough that the writer isn't kept
 * waiting when the network is slow or gone.
 */
export const NEWEST_WAIT = 8000;
/**
 * How long the picked version gets to take over. A browser may first have to
 * start it, and it may wait for the version before to finish what it was
 * doing. If it hasn't taken over by then, the page doesn't reload.
 */
export const TAKE_OVER_WAIT = 6000;
/**
 * How long a worker gets to say which version it runs. One that doesn't is
 * taken as a worker from before it could (build unknown).
 */
export const ANSWER_WAIT = 2000;
/**
 * What workers and pages ask each other to learn which version the other
 * runs (pwa/service-worker.js, src/offline/offline.ts). Pages and workers of
 * different versions use it with each other: never rename it.
 */
export const WHICH_VERSION = "faden:which-version";

type Listening = Pick<EventTarget, "addEventListener" | "removeEventListener">;
export type Worker = Listening & Pick<ServiceWorker, "state" | "postMessage">;
export type Registration<W extends Worker = Worker> = Listening & {
  update(): Promise<unknown>;
  readonly installing: W | null;
  readonly waiting: W | null;
  readonly active: W | null;
};
export type Container<W extends Worker = Worker> = Listening & {
  readonly controller: W | null;
};

/** Resolves after `ms`, or as soon as `signal` aborts. */
const delay = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      done();
    });
  });

/**
 * Asks the server for its newest version, waits at most `wait` ms for what
 * is installing to settle, and resolves to the newest installed worker, or
 * null if none is installed. Offline, it doesn't ask.
 */
export async function newestWaiting<W extends Worker>(
  registration: Registration<W>,
  online: boolean,
  wait = NEWEST_WAIT,
): Promise<W | null> {
  const stop = new AbortController();
  const { signal } = stop;
  try {
    if (online)
      await Promise.race([
        (async () => {
          try {
            await registration.update();
          } catch {
            // No connection, or the new version failed: what is installed.
          }
          const installing = registration.installing;
          if (installing && !signal.aborted)
            await new Promise<void>((done) => {
              const settled = () => {
                if (installing.state !== "installing") done();
              };
              installing.addEventListener("statechange", settled, { signal });
              signal.addEventListener("abort", () => done());
              settled();
            });
        })(),
        delay(wait, signal),
      ]);
  } finally {
    stop.abort();
  }
  // Newest first. A newer worker that installed replaces the waiting one,
  // which turns redundant: by its state, whichever slot it still shows in.
  return (
    [registration.installing, registration.waiting].find(
      (worker) => worker?.state === "installed",
    ) ?? null
  );
}

/**
 * Asks `worker` (with `send`) to take over, and waits at most `wait` ms until
 * it is the registration's active worker and controls this page. Resolves to
 * whether it does. Every listener goes when it settles, also when `send`
 * throws, which rejects.
 */
export async function takeOver<W extends Worker>({
  container,
  registration,
  worker,
  send,
  wait = TAKE_OVER_WAIT,
}: {
  container: Container<W>;
  registration: Registration<W>;
  worker: W;
  send: (worker: W) => void;
  wait?: number;
}): Promise<boolean> {
  const tookOver = () =>
    registration.active === worker && container.controller === worker;
  const stop = new AbortController();
  const { signal } = stop;
  try {
    if (tookOver()) return true;
    const settled = new Promise<void>((done) => {
      const look = () => {
        if (tookOver() || worker.state === "redundant") done();
      };
      container.addEventListener("controllerchange", look, { signal });
      worker.addEventListener("statechange", look, { signal });
      void delay(wait, signal).then(done);
    });
    send(worker);
    await settled;
    return tookOver();
  } finally {
    stop.abort();
  }
}

/**
 * Which version `worker` runs, as it says itself, or null if it doesn't say
 * within `wait` ms (a version from before it could, or not running).
 */
export async function activeBuild(
  worker: Worker | null,
  wait = ANSWER_WAIT,
): Promise<string | null> {
  if (!worker) return null;
  const stop = new AbortController();
  const channel = new MessageChannel();
  try {
    const answer = new Promise<string | null>((done) => {
      channel.port1.onmessage = (event) =>
        done(typeof event.data === "string" ? event.data : null);
      void delay(wait, stop.signal).then(() => done(null));
    });
    worker.postMessage(WHICH_VERSION, [channel.port2]);
    return await answer;
  } finally {
    stop.abort();
    channel.port1.close();
  }
}

/**
 * With no worker to pick: whether the site has moved on from this page's
 * version, so a reload loads another one. The active worker says which
 * version it runs; one that doesn't (from before it could) is judged by
 * whether the worker controlling this page is still `original`, the one that
 * first controlled it. "current" means there is nothing to update to.
 */
export async function movedOn({
  registration,
  container,
  original,
  ownBuild,
  wait = ANSWER_WAIT,
}: {
  registration: Registration;
  container: Container;
  original: Worker | null;
  ownBuild: string | null;
  wait?: number;
}): Promise<"moved" | "current"> {
  const build = await activeBuild(registration.active, wait);
  if (build !== null) return build !== ownBuild ? "moved" : "current";
  const controller = container.controller;
  return controller && controller !== original ? "moved" : "current";
}
