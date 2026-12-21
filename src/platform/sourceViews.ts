// Which files open in their Markdown source, on this device. Kept apart
// from the writing, so the saved workspace and backups stay as they are
// and versions of the app that don't know this choice read them unchanged.

// New name: see tests/kept-names.test.js.
export const SOURCE_VIEWS_KEY = "faden.sourceViews";

/** The ids of the files shown as source, as last read or set here. */
let shown: Set<string> | null = null;
/** Choices storage refused (it may be full), on or off, laid over each read. */
const unsaved = new Map<string, boolean>();
/** Reads the list again, as another tab may have changed it. */
function load() {
  const ids = new Set<string>();
  try {
    const list: unknown = JSON.parse(
      localStorage.getItem(SOURCE_VIEWS_KEY) ?? "[]",
    );
    if (Array.isArray(list))
      for (const id of list) if (typeof id === "string") ids.add(id);
  } catch {
    // Unreadable or refused: what this page knows stands.
    return shown ?? ids;
  }
  for (const [id, on] of unsaved)
    if (on) ids.add(id);
    else ids.delete(id);
  return ids;
}
const read = () => (shown ??= load());

/** Whether the file `id` opens in its Markdown source. */
export const showsSource = (id: string) => read().has(id);

/** Sets whether the file `id` opens in its Markdown source. */
export function setShowsSource(id: string, on: boolean) {
  // From the stored list, so another tab's choices stay.
  const ids = (shown = load());
  if (ids.has(id) === on) return;
  if (on) ids.add(id);
  else ids.delete(id);
  unsaved.set(id, on);
  try {
    localStorage.setItem(SOURCE_VIEWS_KEY, JSON.stringify([...ids]));
    unsaved.clear();
  } catch {
    // Private windows or full storage may refuse: the choice holds until
    // the page closes. No writing is in it.
  }
}
