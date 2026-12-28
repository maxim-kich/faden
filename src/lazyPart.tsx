import {
  lazy,
  Suspense,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";

/**
 * A part of the app loaded only when it is first needed, like `lazy`, with
 * these differences:
 * - `preload()` starts loading it early, for example when the pointer or
 *   focus reaches the control that opens it, and is done once it has loaded
 *   or couldn't; `loaded()` says whether it has;
 * - with `idle`, it loads by itself once the page is idle after starting,
 *   for small parts a writer may open at any moment by a shortcut;
 * - once loaded it renders at once, so a Suspense never flashes a fallback;
 * - with `fallback`, it brings its own Suspense, showing that until loaded.
 */
export function lazyPart<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  options: { idle?: boolean; fallback?: ReactNode } = {},
) {
  let loaded: ComponentType<P> | undefined;
  let loading: Promise<{ default: ComponentType<P> }> | undefined;
  const start = () =>
    (loading ??= load().then(
      (module) => {
        loaded = module.default;
        return module;
      },
      (error) => {
        // A failed load (say, offline) may be tried again later.
        loading = undefined;
        throw error;
      },
    ));
  const preload = () =>
    start().then(
      () => {},
      () => {},
    );
  if (options.idle) whenIdle(preload);
  const Lazy = lazy(start) as unknown as ComponentType<P>;
  const ownSuspense = "fallback" in options;
  function Part(props: P) {
    // Chosen once per mount: switching between the two would remount it.
    const [Ready] = useState(() => loaded);
    if (Ready) return <Ready {...props} />;
    return ownSuspense ? (
      <Suspense fallback={options.fallback}>
        <Lazy {...props} />
      </Suspense>
    ) : (
      <Lazy {...props} />
    );
  }
  return Object.assign(Part, { preload, loaded: () => !!loaded });
}

/** Runs `task` once the page has loaded and the browser is idle. */
function whenIdle(task: () => void) {
  if (typeof window === "undefined") return;
  const idle = () =>
    "requestIdleCallback" in window
      ? requestIdleCallback(task, { timeout: 4000 })
      : setTimeout(task, 1500);
  if (document.readyState === "complete") idle();
  else window.addEventListener("load", idle, { once: true });
}
