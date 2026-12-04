import { useEffect, useState } from "react";

/**
 * How long a closing right-hand panel or card stays to slide out: the exit
 * (side-out in style.css) runs at --motion-base, 160 ms; a little more so
 * it always finishes.
 */
export const EXIT_MS = 220;

/**
 * What was shown just before `shown` changed, for as long as it slides out;
 * otherwise null. Worked out while rendering, so a closing panel stays the
 * same mounted component from its last open frame to its last leaving one
 * (no remount that would run its opening effects again). Showing it again
 * ends its exit at once.
 *
 * Use: render the panel while `shown || leaving`, with a `leaving` class
 * (and `inert`) while it is only leaving.
 */
export function useLeaving<T>(shown: T | null): T | null {
  const [state, setState] = useState<{ shown: T | null; leaving: T | null }>({
    shown,
    leaving: null,
  });
  let { leaving } = state;
  if (state.shown !== shown) {
    leaving = state.shown;
    setState({ shown, leaving });
  }
  useEffect(() => {
    if (state.leaving === null) return;
    const gone = state.leaving;
    const timer = setTimeout(
      () => setState((s) => (s.leaving === gone ? { ...s, leaving: null } : s)),
      EXIT_MS,
    );
    return () => clearTimeout(timer);
  }, [state.leaving]);
  return leaving === shown ? null : leaving;
}
