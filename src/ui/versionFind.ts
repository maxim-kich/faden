/**
 * Find in a version shown as plain Markdown: its changes since then, or a
 * version the visual editor can't show. The page's own text is searched and
 * marked with CSS highlights, so nothing in it changes.
 */
import { MARK_LIMIT, reveal, type FindTarget } from "../FindBar";
import { findInSource, type TextMatch } from "../replace";

/** A run of shown text: `at` counts from the start of everything shown,
 *  `start` from the start of the text it is read in. */
type Run = { node: Text; at: number; start: number };

/** The last run that starts at or before `offset`. */
function runAt(runs: Run[], key: "at" | "start", offset: number): Run {
  let low = 0;
  let high = runs.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (runs[middle][key] <= offset) low = middle;
    else high = middle - 1;
  }
  return runs[low];
}

export function shownText(root: HTMLElement): FindTarget {
  const shown: Run[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let length = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement!.closest(".sr-only")) continue;
    shown.push({ node, at: length, start: length });
    length += node.length;
  }
  // Among changes two texts are shown at once. Each is searched as it
  // reads, so a phrase is found across words the other text has there.
  const texts = ["ins", "del"].map((other) => {
    let text = "";
    const runs: Run[] = [];
    for (const run of shown) {
      if (run.node.parentElement!.closest(other)) continue;
      runs.push({ ...run, start: text.length });
      text += run.node.data;
    }
    return { text, runs };
  });
  const range = (match: TextMatch) => {
    const first = runAt(shown, "at", match.from);
    const last = runAt(shown, "at", match.to - 1);
    const range = document.createRange();
    range.setStart(first.node, match.from - first.at);
    range.setEnd(last.node, match.to - last.at);
    return range;
  };
  let selected = { from: 0, to: 0 };
  return {
    mark(matches, current = -1) {
      // A browser without highlights still counts and steps through them.
      if (!window.CSS?.highlights) return;
      CSS.highlights.delete("find-match");
      CSS.highlights.delete("find-match-current");
      if (!matches.length) return;
      CSS.highlights.set(
        "find-match",
        new Highlight(
          ...matches
            .slice(0, MARK_LIMIT)
            .filter((_, i) => i !== current)
            .map(range),
        ),
      );
      if (matches[current])
        CSS.highlights.set(
          "find-match-current",
          new Highlight(range(matches[current])),
        );
    },
    matches(pattern) {
      const found = new Map<string, TextMatch>();
      for (const { text, runs } of texts)
        for (const match of findInSource(text, pattern)) {
          const place = (offset: number) => {
            const run = runAt(runs, "start", offset);
            return run.at + offset - run.start;
          };
          const from = place(match.from);
          const to = place(match.to - 1) + 1;
          // Words both texts have are found in each.
          found.set(`${from}-${to}`, { ...match, from, to });
        }
      return [...found.values()].sort((a, b) => a.from - b.from);
    },
    selection: () => ({ ...selected, text: "" }),
    select(match) {
      selected = match;
      const scroller = root.closest<HTMLElement>(".document-scroll");
      const box = range(match).getBoundingClientRect();
      if (scroller) reveal(scroller, box.top, box.bottom);
    },
    // A version is never changed.
    replace() {},
  };
}
