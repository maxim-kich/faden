// Which Scroll is open, on this device, for each workspace. Kept apart from
// the writing: the workspace's own "open file" record stays a file, so
// versions of the app that don't know Scrolls read it unchanged.

// New name: see tests/kept-names.test.js.
export const OPEN_SCROLL_KEY = "faden.openScroll";

function read(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(OPEN_SCROLL_KEY) ?? "{}",
    );
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

/** The folder whose Scroll was open in the workspace, if any. */
export function openScroll(workspace: string): string | null {
  const folder = Object.hasOwn(read(), workspace) ? read()[workspace] : null;
  return typeof folder === "string" && folder ? folder : null;
}

/** Remembers the open Scroll (null: a file is open). */
export function setOpenScroll(workspace: string, folder: string | null) {
  const all = read();
  if ((all[workspace] ?? null) === folder) return;
  if (folder)
    Object.defineProperty(all, workspace, {
      value: folder,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  else delete all[workspace];
  try {
    localStorage.setItem(OPEN_SCROLL_KEY, JSON.stringify(all));
  } catch {
    // Private windows may refuse storage: the Scroll opens until the page
    // closes. No writing is in it.
  }
}
