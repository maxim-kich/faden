// The words an engine hears, without those the writer took over while they
// could still change: typed into, or walked away from, they are the writer's
// as they stand. The engine doesn't know, and tells them again, often put
// right. Plain strings: no engine, no browser.

const split = (text: string) => text.split(/\s+/).filter(Boolean);
const letters = (words: string[]) =>
  words
    .join("")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

/** How many of `words`, from the first, are `taken` heard again. By their
 *  letters, not by count: "no body" may come back as "nobody". */
export function heardAgain(taken: string[], words: string[]): number {
  if (!taken.length) return 0;
  const goal = letters(taken);
  // How many letters apart `taken` is from each start of `words`.
  let row = Array.from({ length: goal.length + 1 }, (_, i) => i);
  let best = 0;
  let least = Infinity;
  for (let count = 0; count <= words.length; count++) {
    for (const letter of count ? letters([words[count - 1]]) : "") {
      const next = [row[0] + 1];
      for (let i = 1; i <= goal.length; i++)
        next[i] = Math.min(
          next[i - 1] + 1,
          row[i] + 1,
          row[i - 1] + (goal[i - 1] === letter ? 0 : 1),
        );
      row = next;
    }
    // As far apart, the one with about as many words.
    const apart = row[goal.length] + Math.abs(count - taken.length) / 100;
    if (apart < least) {
      least = apart;
      best = count;
    }
  }
  return best;
}

/** Tells an engine's words on, without those the writer took over. */
export function heardWords(tell: {
  onInterim(words: string): void;
  onFinal(words: string): void;
}) {
  let taken: string[] = [];
  let open: string[] = [];
  return {
    /** `settled`: words that won't change any more; `next`: all after them. */
    hear(settled: string, next: string) {
      const words = split(settled);
      if (words.length) {
        // Only the first of the words taken over have settled: the others
        // are still to come.
        const part = letters(words).length < letters(taken).length * 0.7;
        const rest = part ? [] : words.slice(heardAgain(taken, words));
        taken = part ? taken.slice(heardAgain(words, taken)) : [];
        if (rest.length) tell.onFinal(rest.join(" "));
      }
      open = split(next);
      tell.onInterim(open.slice(heardAgain(taken, open)).join(" "));
    },
    /** The writer took over the words told last. */
    settle() {
      taken = open;
    },
    /** The next words are a recording of their own. */
    reset() {
      taken = open = [];
    },
  };
}
