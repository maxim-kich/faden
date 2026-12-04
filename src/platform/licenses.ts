/**
 * Faden's license and the third-party notices, for Settings → About. The
 * address is this build's own file (scripts/licenses.mjs), so a page never
 * shows another release's notices. The offline worker doesn't keep it, and
 * nothing here stores it: it loads only when the writer asks.
 */
import url from "virtual:faden-licenses";

/** The text, or null when it couldn't be loaded. Never throws. */
export async function loadLicenses(): Promise<string | null> {
  try {
    const response = await fetch(url);
    // Anything else, such as the app's page answering a missing file, is
    // not the licenses.
    if (!response.ok) return null;
    if (!/^text\/plain\b/i.test(response.headers.get("Content-Type") ?? ""))
      return null;
    const text = await response.text();
    return text.startsWith("Faden\n") ? text : null;
  } catch {
    return null;
  }
}
