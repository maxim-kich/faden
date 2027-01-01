import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";

let tell: (name: string) => void = () => {};
/** Says that what the writer pressed couldn't be loaded. */
export const sayMissing = () => tell("");
/** Hears the name of each part a writer opened that couldn't be loaded. */
export const onMissingPart = (listener: typeof tell) => void (tell = listener);

// The build asks for a part's styles only once, even if that fails: without
// this, a part loaded at the second try would come without its styles.
// Each with its next try, once that is under way, for all who wait for it.
const failedStyles = new Map<HTMLLinkElement, Promise<unknown> | undefined>();
if (typeof window !== "undefined")
  window.addEventListener(
    "error",
    ({ target }) => {
      if (target instanceof HTMLLinkElement && target.rel === "stylesheet")
        failedStyles.set(target, undefined);
    },
    true,
  );
const stylesAgain = () =>
  Promise.all(
    [...failedStyles].map(([link, trying]) => {
      trying ??= new Promise((done, failed) => {
        const again = link.cloneNode() as HTMLLinkElement;
        again.onload = done;
        again.onerror = failed;
        link.replaceWith(again);
      }).finally(() => failedStyles.delete(link));
      failedStyles.set(link, trying);
      return trying;
    }),
  );

/** What `load` gives, with the styles that failed before. */
export const loadWithStyles = <T,>(load: () => Promise<T>) =>
  Promise.all([load(), stylesAgain()]).then(([part]) => part);

/**
 * A part of the app loaded only when it is first needed. While it loads,
 * its `fallback` shows; once loaded it renders at once.
 * - `preload()` starts loading it early, for example when the pointer or
 *   focus reaches the control that opens it, and is done once it has loaded
 *   or couldn't; `loaded()` says whether it has;
 * - with `idle`, it loads by itself once the page is idle after starting,
 *   for small parts a writer may open at any moment by a shortcut;
 * - if it can't be loaded (offline, or replaced by a newer release), the
 *   rest of the page stays: React's own `lazy` would take the whole app
 *   away. It is tried again as the device comes online, and when it is next
 *   shown;
 * - `onMissing` is given while the writer waits for it: called when it can't
 *   be loaded, to close what was opening, after which `onMissingPart` hears
 *   its `name`, or "" for a part that says no more than that it failed.
 */
export function lazyPart<C extends ComponentType<any>>(
  load: () => Promise<{ default: C }>,
  options: {
    idle?: boolean;
    fallback?: ReactNode | ((props: ComponentProps<C>) => ReactNode);
    name?: string;
  } = {},
) {
  type P = ComponentProps<C>;
  let loaded: ComponentType<P> | undefined;
  let loading: Promise<void> | undefined;
  const start = () =>
    (loading ??= loadWithStyles(load).then(
      (module) => void (loaded = module.default),
      (error) => {
        // A failed load (say, offline) may be tried again later.
        loading = undefined;
        throw error;
      },
    ));
  const preload = () => start().catch(() => {});
  const missing = () => tell(options.name ?? "");
  if (options.idle) whenIdle(preload);
  function Part({ onMissing, ...props }: P & { onMissing?: () => void }) {
    const [Ready, setReady] = useState(() => loaded);
    const latest = useRef(onMissing);
    latest.current = onMissing;
    const waiting = !!onMissing;
    useEffect(() => {
      if (Ready) return;
      let shown = true;
      const get = () =>
        void preload().then(() => {
          if (!shown) return;
          if (loaded) return setReady(() => loaded);
          if (!latest.current) return;
          latest.current();
          missing();
        });
      get();
      window.addEventListener("online", get);
      return () => {
        shown = false;
        window.removeEventListener("online", get);
      };
    }, [Ready, waiting]);
    const own = props as unknown as P;
    if (Ready) return <Ready {...own} />;
    const { fallback } = options;
    return typeof fallback === "function" ? fallback(own) : fallback;
  }
  return Object.assign(Part, { preload, loaded: () => !!loaded, missing });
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
