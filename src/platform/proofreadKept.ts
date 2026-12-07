// Whether this device keeps any proofread (src/platform/proofreadStore.ts),
// read at start without loading proofreading: a writer with nothing kept
// never downloads it at start.

// New name: see tests/kept-names.test.js.
/** Set while the proofread store may hold anything. */
export const PROOFREADS_KEPT_KEY = "faden.proofreads.kept";

export function proofreadsKept() {
  try {
    return !!localStorage.getItem(PROOFREADS_KEPT_KEY);
  } catch {
    // Unreadable storage: proofreading loads when first used.
  }
}
