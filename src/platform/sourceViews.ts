// Which files open in their Markdown source, on this device. Kept apart
// from the writing, so the saved workspace and backups stay as they are
// and versions of the app that don't know this choice read them unchanged.

// New name: see tests/kept-names.test.js.
export const SOURCE_VIEWS_KEY = "faden.sourceViews";

/** The ids of the files shown as source, read once. */
let shown: Set<string> | null = null;
function read() {
  if (!shown) {
    shown = new Set();
    try {
      const list: unknown = JSON.parse(
        localStorage.getItem(SOURCE_VIEWS_KEY) ?? "[]",
      );
      if (Array.isArray(list))
        for (const id of list) if (typeof id === "string") shown.add(id);
    } catch {
      // Unreadable or refused: every file opens in the visual editor.
    }
  }
  return shown;
}

/** Whether the file `id` opens in its Markdown source. */
export const showsSource = (id: string) => read().has(id);

/** Sets whether the file `id` opens in its Markdown source. */
export function setShowsSource(id: string, on: boolean) {
  const ids = read();
  if (ids.has(id) === on) return;
  if (on) ids.add(id);
  else ids.delete(id);
  try {
    localStorage.setItem(SOURCE_VIEWS_KEY, JSON.stringify([...ids]));
  } catch {
    // Private windows may refuse storage: the choice holds until the page
    // closes. No writing is in it.
  }
}
