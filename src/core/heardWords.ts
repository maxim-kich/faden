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

/** All digits: "3rd" and "B2" have letters to go by. */
const isFigure = (word: string) => /^\p{N}+$/u.test(word);
/** The most words a figure is spoken in: 25 is "fünf und zwanzig". */
const spokenIn = (figure: string) => 2 * figure.length - 1;
/** Too few letters to be all of a figure: "one" for 150, "twenty" for 25,
 *  "twenty-five" for 25-30. A round one is short: "ten", "forty". */
const isPartOf = (spoken: string[], figure: string) =>
  letters(spoken).length < 4 * figure.replace(/^(.)0$/, "$1").length - 1;
/** Where `next` stands in `words`, after the number that begins at `from`. */
function pastNumber(
  words: string[],
  from: number,
  figure: string,
  next: string,
) {
  const at = words.indexOf(next, from + 1);
  return at <= from + spokenIn(figure) ? at : -1;
}

/** `heardAgain` for a number in figures on one side and in words on the
 *  other, where letters say nothing. By its place, in any language: every
 *  word around it has to be the same. 0 when that isn't clear. */
function heardInFigures(taken: string[], words: string[]): number {
  const [a, b] = [taken, words].map((side) =>
    side.map((word) => letters([word])),
  );
  let i = 0;
  let j = 0;
  let sure = false;
  let number = false;
  while (i < a.length) {
    const figure = isFigure(a[i]);
    // At the end nothing says that the next words are this number, and
    // another figure may be more of it: they are told, for a number told
    // twice is better than a word lost.
    if (figure && i + 1 === a.length && a[i] !== b[j]) break;
    if (j === b.length) return 0;
    if (figure && !isFigure(b[j])) {
      j = pastNumber(b, j, a[i], a[i + 1]);
      if (j < 0) return 0;
      number = true;
      i++;
    } else if (!figure && isFigure(b[j])) {
      const at = pastNumber(a, i, b[j], b[j + 1]);
      if (at < 0 && a.length - i > spokenIn(b[j])) return 0;
      if (at < 0 && isPartOf(a.slice(i), b[j])) break;
      i = at < 0 ? a.length : at;
      j++;
    } else {
      if (!figure && (!a[i] || a[i] !== b[j])) return 0;
      sure ||= !figure;
      i++;
      j++;
    }
  }
  // "3 to" may as well have been "back to".
  return sure && !(number && a.length < 3) ? j : 0;
}

/** How many of `words`, from the first, are `taken` heard again. By their
 *  letters, not by count: "no body" may come back as "nobody". */
export function heardAgain(taken: string[], words: string[]): number {
  if (!taken.length) return 0;
  const inFigures = heardInFigures(taken, words);
  if (inFigures) return inFigures;
  const goal = letters(taken);
  const first = letters(words.slice(0, 1));
  if (taken.length === 1 && isFigure(goal) && isFigure(first) && goal !== first)
    return 0;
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
  // Figures share few letters with any word: a poor likeness says nothing.
  const oneInFigures =
    /\p{N}/u.test(goal) !== /\p{N}/u.test(words.slice(0, best).join(""));
  return oneInFigures && least > goal.length / 2 ? 0 : best;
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
        const part =
          !heardInFigures(taken, words) &&
          letters(words).length < letters(taken).length * 0.7;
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
