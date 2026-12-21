// Whether the writing shows as its Markdown, on this device, for each
// workspace: one choice for all its files and Scrolls. Kept apart from the
// writing, so the saved workspace and backups stay as they are.
import { openScroll } from "./openScroll";

// New name: see tests/kept-names.test.js.
export const MARKDOWN_VIEW_KEY = "faden.markdownView";
// Before, each file and each Scroll had a choice of its own: a list of file
// ids, and lists of folders by workspace. Only read now, and left in place
// for versions of the app that still use them.
export const SOURCE_VIEWS_KEY = "faden.sourceViews";
export const SCROLL_SOURCE_VIEWS_KEY = "faden.scrollSourceViews";

/** The choices as last read or set here. */
let known = new Map<string, unknown>();

/** What is stored under `key`: null if nothing is, or it can't be read. */
function stored(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}
const entries = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.entries(value)
    : [];

/** What was chosen for the Scroll open in the workspace, or else for the
 *  open file, when each had its own choice. */
function chosenBefore(workspace: string, file: string) {
  const folder = openScroll(workspace);
  const list = folder
    ? new Map(entries(stored(SCROLL_SOURCE_VIEWS_KEY))).get(workspace)
    : stored(SOURCE_VIEWS_KEY);
  return Array.isArray(list) && list.includes(folder ?? file);
}

/** Whether the workspace shows Markdown. The first time, it goes on as its
 *  open `file` or Scroll was left. */
export function showsMarkdown(workspace: string, file: string): boolean {
  if (!known.has(workspace))
    known = new Map([...entries(stored(MARKDOWN_VIEW_KEY)), ...known]);
  if (!known.has(workspace))
    setShowsMarkdown(workspace, chosenBefore(workspace, file));
  return known.get(workspace) === true;
}

export function setShowsMarkdown(workspace: string, on: boolean) {
  known.set(workspace, on);
  try {
    // Onto what is stored, so another tab's workspace keeps its choice.
    const all = new Map(entries(stored(MARKDOWN_VIEW_KEY))).set(workspace, on);
    localStorage.setItem(
      MARKDOWN_VIEW_KEY,
      JSON.stringify(Object.fromEntries(all)),
    );
  } catch {
    // Private windows may refuse storage: the choice holds until the page
    // closes. No writing is in it.
  }
}
