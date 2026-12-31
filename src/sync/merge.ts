// Two texts that both came from a third one: what was changed in different
// paragraphs is put together, and where both changed the same paragraph the
// writer has a choice. Plain rules, not connected to anything yet. Whoever
// calls them keeps both whole texts as versions of the file.
import { diffArrays } from "diff";
import { marked, type Tokens } from "marked";
import { followToo, onlyLinksFollowed } from "../core/followedLinks";
import { sourceOnlyReason } from "../markdownPolicy";

/** A passage both changed, each in its way. */
export type Choice = {
  /** As it was before. */
  common: string;
  /** What is on the page until the writer chooses: from the text that was
   *  edited last. */
  stands: string;
  other: string;
};
export type Texts = {
  /** What both last had in common. */
  common: string;
  here: string;
  there: string;
  /** Which of the two was edited last. */
  later: "here" | "there";
  /** Whether the app reads the text and writes it again as it is. That needs
   *  the visual editor, so it comes from outside. */
  isKept: (markdown: string) => boolean;
};
export type Merged = {
  markdown: string;
  choices: Choice[];
  /** Whether all of both is on the page, also if one of them wrote on in a
   *  paragraph, and nothing is to choose. If not, some words are only in what
   *  is kept of the two. */
  hasAll: boolean;
};

/** The smallest part that is put together as a whole. */
type Piece = {
  text: string;
  /** The line ends after it. */
  gap: string;
  /** The same for pieces that say the same. */
  key: string;
  /** Of a list: whether its items stand without empty lines between them. */
  item?: "tight" | "loose";
  /** Of a list with numbers: one for all its items, with the number it starts
   *  with. */
  list?: { start: number };
  /** Of the first item: that number, or that it goes on where the list before
   *  it ended. */
  start?: number | "on";
  prev?: Piece;
  next?: Piece;
  /** Its words, once they were needed. */
  words?: Set<string>;
};

/** What a phone does in about a second. Above any of these the later text
 *  stands. Characters in all three texts together, pieces of one of them, and
 *  pieces changed on one device: */
const LONGEST = 4_000_000;
const MOST_PIECES = 15_000;
const MOST_CHANGES = 1000;
/** Characters to compare word by word: those on one side, once for each piece
 *  on the other. */
const MOST_COMPARED = 2_000_000;

/** The number of an item changes with every item before it, and what is nested
 *  in it stands further in below a wider one. */
function keyOf(text: string, item: Piece["item"]): string {
  if (!item) return text;
  const digits = /^\s*(\d+)/.exec(text)?.[1].length;
  if (!digits) return `item ${text}`;
  const inner = text.replace(new RegExp(`\\n {${digits}}`, "g"), "\n");
  return `item ${inner.replace(/^\s*\d+/, "#")}`;
}
const numberOf = (text: string) => Number(/\d+/.exec(text)![0]);
/** The dot or bracket after it: another one is another list. */
const signOf = (text: string) => /\d+(.)/.exec(text)![1];

/** A paragraph, a heading, an item of a list with all that is in it, a table,
 *  a block of code. Nothing if they don't add up to the text. */
function cut(markdown: string): Piece[] | undefined {
  const pieces: Piece[] = [];
  let all = "";
  /** The last number there was. */
  let count: number | undefined;
  const add = (raw: string, item?: Piece["item"], list?: Piece["list"]) => {
    all += raw;
    const text = raw.trimEnd();
    if (!text) {
      const last = pieces.at(-1);
      if (last) last.gap += raw;
      return;
    }
    pieces.push({
      text,
      gap: raw.slice(text.length),
      key: keyOf(text, item),
      item,
      list,
    });
  };
  for (const token of new marked.Lexer({ gfm: true }).blockTokens(markdown))
    if (token.type === "list") {
      const list = token as Tokens.List;
      const { items, loose, ordered } = list;
      const start = Number(list.start);
      const numbers = ordered ? { start } : undefined;
      const goesOn = count !== undefined && start === count + 1;
      items.forEach(({ raw }, i) => {
        add(raw, loose ? "loose" : "tight", numbers);
        if (!ordered) return;
        count = numberOf(raw);
        if (!i) pieces.at(-1)!.start = goesOn ? "on" : start;
      });
      // The line end after the last item is only in the list's own text.
      add(token.raw.slice(items.reduce((n, { raw }) => n + raw.length, 0)));
    } else add(token.raw);
  pieces.forEach((piece, i) => {
    piece.prev = pieces[i - 1];
    piece.next = pieces[i + 1];
  });
  return all === markdown ? pieces : undefined;
}

/** What is between two pieces: what was between them before, or what keeps
 *  them apart. */
function between(a: Piece, b: Piece): string {
  if (a.next?.key === b.key) return a.gap;
  // Two empty lines or more may be a break.
  if (b.prev?.key === a.key)
    return a.gap.length > Math.max(2, b.prev.gap.length) ? a.gap : b.prev.gap;
  return a.item && b.item && (a.item === "tight" || b.item === "tight")
    ? "\n"
    : "\n\n";
}
/** `like`: the text whose end it gets. */
const join = (pieces: Piece[], like: Piece[] = pieces) =>
  pieces
    .map((piece, i) => {
      const next = pieces[i + 1];
      return piece.text + (next ? between(piece, next) : like.at(-1)!.gap);
    })
    .join("");
/** Counts the items of lists anew: from where a list starts, or on from the one
 *  before it. */
function numbered(pieces: Piece[]): Piece[] {
  const begun = new Set<Piece["list"]>();
  let count: number | undefined;
  return pieces.map((piece, i) => {
    const { list, text, start, prev } = piece;
    if (!list) return piece;
    const before = pieces[i - 1];
    const isInside = before?.list && signOf(before.text) === signOf(text);
    const goesOn =
      isInside || (start === undefined ? begun.has(list) : start === "on");
    begun.add(list);
    const own = numberOf(text);
    // Some write the same number before each.
    const step = prev?.list && numberOf(prev.text) === own ? 0 : 1;
    if (goesOn && count !== undefined) count += step;
    else count = typeof start === "number" ? start : list.start;
    if (count === own) return piece;
    // What else is in the item stands below its words.
    const wider = String(count).length - /\d+/.exec(text)![0].length;
    const lines = text.replace(/\d+/, String(count));
    return {
      ...piece,
      text:
        wider > 0
          ? lines.replace(/\n(?=.)/g, "\n" + " ".repeat(wider))
          : lines.replace(new RegExp(`\\n {${-wider}}`, "g"), "\n"),
    };
  });
}
/** The items of both count as the one says that changed it, the later one if
 *  both did, and are in the list they were in. */
function countAlike(common: Piece[], last: Side, first: Side, all: Piece[]) {
  const lists = new Map<Piece["list"], Piece["list"]>();
  common.forEach((was, i) => {
    if (!was.list) return;
    const [a, b] = [last, first].map((x) => x.now[i] ?? x.moved.get(i)?.piece);
    for (const x of [a, b]) if (x?.list) lists.set(x.list, was.list);
    if (!a?.list || !b?.list) return;
    const isChanged = (a.start ?? "on") !== (was.start ?? "on");
    a.start = b.start = isChanged ? a.start : (b.start ?? a.start);
  });
  for (const x of all) x.list = lists.get(x.list) ?? x.list;
}
const textOf = (pieces: Piece[]) => join(pieces).trimEnd();

/** Whether a paragraph is another one reworded: at least half of its words are
 *  still in it. */
function isReworded(before: Piece, after: Piece): boolean {
  const wordsIn = (x: Piece) =>
    (x.words ??= new Set(x.text.toLowerCase().match(/[\p{L}\p{N}]+/gu)));
  const [was, is] = [wordsIn(before), wordsIn(after)];
  let left = 0;
  for (const word of was) if (is.has(word)) left++;
  return was.size > 0 && left * 2 >= was.size;
}

/** Which of `came` each of `gone` clearly became: the two places. None if that
 *  can't be told, as when a paragraph was split. */
function reworded(gone: Piece[], came: Piece[]): [number, number][] {
  if (
    gone.length === came.length &&
    gone.every((piece, i) => isReworded(piece, came[i]))
  )
    return gone.map((_, i) => [i, i]);
  const lengthOf = (pieces: Piece[]) =>
    pieces.reduce((n, { text }) => n + text.length, 0);
  if (
    lengthOf(gone) * came.length + lengthOf(came) * gone.length >
    MOST_COMPARED
  )
    return [];
  const pairs: [number, number][] = [];
  gone.forEach((piece, i) => {
    const next = (pairs.at(-1)?.[1] ?? -1) + 1;
    const to = came.findIndex((x, n) => n >= next && isReworded(piece, x));
    if (to >= 0) pairs.push([i, to]);
  });
  const isPair = (i: number, n: number) =>
    pairs.some((x) => x[0] === i && x[1] === n);
  const isClear = gone.every((piece, i) =>
    came.every(
      (x, n) =>
        isPair(i, n) || (!isReworded(piece, x) && !isReworded(x, piece)),
    ),
  );
  return isClear ? pairs : [];
}

/** Whether two could have written the same by chance: "No." Chinese and
 *  Japanese have no spaces between words. */
const isShort = ({ text }: Piece) =>
  (text.match(/[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}]|[\p{L}\p{N}]+/gu)?.length ??
    0) < 6;
/** Whether a piece is more than a scene break. */
const hasWords = (key: string) => !/^[-*_\s]+$/.test(key);

/** Whether something was only put into a piece, at one place. */
function isIn(piece: Piece, { key: now }: Piece): boolean {
  const { key } = piece;
  let from = 0;
  while (from < key.length && key[from] === now[from]) from++;
  return (
    now.length > key.length && now.endsWith(key.slice(from)) && !isShort(piece)
  );
}

/** The keys that are there more than once. */
function repeated(pieces: Piece[]): Set<string> {
  const [once, more] = [new Set<string>(), new Set<string>()];
  for (const { key } of pieces) (once.has(key) ? more : once).add(key);
  return more;
}

/** What one of the two made of the common pieces. */
type Side = {
  /** For each common piece: what it is now; nothing if it was deleted, moved
   *  or is part of a passage. */
  now: (Piece | undefined)[];
  /** Pieces that became others without telling which became which. */
  passages: { from: number; to: number; pieces: Piece[] }[];
  /** New ones before each common piece, and at the end. */
  added: Piece[][];
  /** The common pieces that are among `added`, at another place. */
  moved: Map<number, { at: number; piece: Piece }>;
};

function changesOf(
  common: Piece[],
  side: Piece[],
  isUnique: (key: string) => boolean,
): Side | undefined {
  const parts = diffArrays(
    common.map((x) => x.key),
    side.map((x) => x.key),
    { maxEditLength: MOST_CHANGES },
  );
  if (!parts) return;
  const now: Side["now"] = [];
  const passages: Side["passages"] = [];
  const added: Piece[][] = Array.from({ length: common.length + 1 }, () => []);
  const moved: Side["moved"] = new Map();

  // What went and what came at the same place.
  const hunks: { from: number; gone: number[]; came: Piece[] }[] = [];
  let [from, at] = [0, 0];
  let hunk: (typeof hunks)[number] | undefined;
  for (const part of parts)
    if (part.added || part.removed) {
      if (!hunk) hunks.push((hunk = { from, gone: [], came: [] }));
      for (let n = 0; n < part.count; n++)
        if (part.added) hunk.came.push(side[at++]);
        else hunk.gone.push(from++);
    } else {
      hunk = undefined;
      for (let n = 0; n < part.count; n++) now[from++] = side[at++];
    }

  // A piece was moved if it went at one place and came at another. Between new
  // ones it is taken for a new one, too: its place among them counts.
  const cameToo = new Set(hunks.flatMap((x) => x.came.map((y) => y.key)));
  const went = new Map<string, number>();
  for (const i of hunks.flatMap((x) => x.gone)) {
    const { key } = common[i];
    if (isUnique(key) && cameToo.has(key)) went.set(key, i);
  }
  const isNew = ({ key }: Piece) => !went.has(key);
  for (const { came } of hunks) {
    const places = came.flatMap((x, n) => (isNew(x) ? [n] : []));
    for (const { key } of came.slice(places[0], (places.at(-1) ?? -1) + 1))
      went.delete(key);
  }
  for (const { from, gone: all, came } of hunks) {
    const gone = all.filter((i) => !went.has(common[i].key));
    const fresh = came.filter(isNew);
    const start = came.findIndex(isNew);
    const isSplit = gone.length > 0 && fresh.length > 0;
    const before = isSplit ? gone[0] : from;
    const after = isSplit ? gone.at(-1)! + 1 : from;
    came.forEach((piece, n) => {
      const i = went.get(piece.key);
      if (i !== undefined)
        moved.set(i, { at: n < start ? before : after, piece });
    });
    if (!isSplit) {
      added[from].push(...came);
      continue;
    }
    added[before].push(...came.slice(0, start));
    const pairs = reworded(
      gone.map((i) => common[i]),
      fresh,
    );
    for (const [i, n] of pairs) now[gone[i]] = fresh[n];
    // Between those: what went and came at one place is a passage. One for one
    // is the same paragraph with other words.
    let [m, n] = [0, 0];
    for (const [i, to] of [...pairs, [gone.length, fresh.length]]) {
      const pieces = fresh.slice(n, to);
      if (m + 1 === i && pieces.length === 1) now[gone[m]] = pieces[0];
      else if (m < i && pieces.length)
        passages.push({ from: gone[m], to: gone[i - 1] + 1, pieces });
      else added[gone[i] ?? after].push(...pieces);
      [m, n] = [i + 1, to + 1];
    }
    added[after].push(...came.slice(start + fresh.length));
  }
  return { now, passages, added, moved };
}

/** New pieces of both at one place. What is in both is there once if it can't be
 *  chance: twice is easier to see than missing. */
function bothAdded(first: Piece[], second: Piece[]): Piece[] {
  // Both have the same passage, and one may have written on in it.
  const isAllIn = (few: Piece[], many: Piece[]) => {
    let n = 0;
    for (const { key } of many) if (key === few[n]?.key) n++;
    const isLong = few.length === many.length || !few.every(isShort);
    return n === few.length && isLong;
  };
  if (isAllIn(first, second)) return second;
  if (isAllIn(second, first)) return first;
  const long = new Set(first.filter((x) => !isShort(x)).map((x) => x.key));
  return [...first, ...second.filter(({ key }) => !long.has(key))];
}

/** Also if it can't be told. */
function isKeptBy({ isKept }: Texts, markdown: string): boolean {
  try {
    return isKept(markdown);
  } catch {
    return false;
  }
}

/**
 * `here` and `there` put together. Nothing if the later one is to stand whole:
 * there is little or nothing in common, or it can't be told what the text
 * would become.
 */
export function mergeTexts(texts: Texts): Merged | undefined {
  const { later } = texts;
  const all = [texts.common, texts.here, texts.there];
  if (!all.every((x) => x.trim() && !x.includes("\r"))) return;
  if (all.join("").length > LONGEST) return;
  const [common, ...both] = all.map(cut);
  if (!common || !both[0] || !both[1]) return;
  if ([common, ...both].some((x) => x!.length > MOST_PIECES)) return;
  const often = new Set([common, ...both].flatMap((x) => [...repeated(x!)]));
  const isUnique = (key: string) => hasWords(key) && !often.has(key);
  const here = changesOf(common, both[0], isUnique);
  const there = here && changesOf(common, both[1], isUnique);
  if (!here || !there) return;
  if ([texts.here, texts.there].some(sourceOnlyReason)) return;
  const [last, first] = later === "here" ? [here, there] : [there, here];
  countAlike(common, last, first, [...both[0], ...both[1]]);
  const isSame = (piece: Piece | undefined, i: number) =>
    piece?.key === common[i].key;

  // Where one of them has a passage, all that the other did in it belongs to it.
  const passages: { from: number; to: number }[] = [];
  for (const { from, to } of [...here.passages, ...there.passages].sort(
    (a, b) => a.from - b.from,
  )) {
    const before = passages.at(-1);
    if (before && from < before.to) before.to = Math.max(before.to, to);
    else passages.push({ from, to });
  }
  // What was moved into one stays where it was.
  const inside = new Set(
    passages.flatMap(({ from, to }) =>
      Array.from({ length: to - from - 1 }, (_, n) => from + 1 + n),
    ),
  );
  for (const { moved, now, added } of [here, there])
    for (const [i, { at, piece }] of moved)
      if (inside.has(at)) {
        moved.delete(i);
        added[at] = added[at].filter((x) => x !== piece);
        now[i] = piece;
      }

  const isMoved = (i: number) => here.moved.has(i) || there.moved.has(i);

  const result: Piece[] = [];
  const choices: Choice[] = [];
  let unclear = 0;
  const leave = (from: number, to: number, stands: Piece[], other: Piece[]) => {
    unclear += to - from;
    result.push(...stands);
    choices.push({
      common: textOf(
        common.slice(from, to).filter((_, n) => !isMoved(from + n)),
      ),
      stands: textOf(stands),
      other: textOf(other),
    });
  };

  const cameFrom = new Map(
    [here, there].flatMap(({ moved }) =>
      [...moved].map(([i, { piece }]) => [piece, i]),
    ),
  );
  const addedAt = (side: Side, i: number) => {
    const across = side === here ? there : here;
    return side.added[i].flatMap((piece) => {
      const n = cameFrom.get(piece);
      if (n === undefined) return [piece];
      // Moved on both: to where it was moved last.
      if (across.moved.has(n)) return side === last ? [piece] : [];
      return [across.now[n] ?? piece];
    });
  };
  const inPassage = (side: Side, from: number, to: number) => {
    const pieces: Piece[] = [];
    let isTouched = false;
    for (let i = from; i < to; i++) {
      const own = side.passages.find((x) => x.from === i)?.pieces ?? [];
      const fresh = [...(i > from ? side.added[i] : []), ...own];
      const now = isMoved(i) ? undefined : side.now[i];
      if (fresh.length || (now && !isSame(now, i))) isTouched = true;
      pieces.push(...fresh, ...(now ? [now] : []));
    }
    return { pieces, isTouched };
  };

  for (let i = 0; i <= common.length; i++) {
    result.push(...bothAdded(addedAt(there, i), addedAt(here, i)));
    if (i === common.length) break;
    if (passages[0]?.from === i) {
      const { from, to } = passages.shift()!;
      const [a, b] = [last, first].map((x) => inPassage(x, from, to));
      if (a.isTouched && b.isTouched && textOf(a.pieces) !== textOf(b.pieces))
        leave(from, to, a.pieces, b.pieces);
      else result.push(...(a.isTouched ? a : b).pieces);
      i = to - 1;
      continue;
    }
    if (isMoved(i)) continue;
    const [a, b] = [last.now[i], first.now[i]];
    if (!a || !b) {
      const left = a ?? b;
      if (!left) continue;
      // Deleted on one device, and changed on the other: it stays.
      if (!onlyLinksFollowed(common[i].key, left.key)) result.push(left);
    } else if (a.key === b.key)
      // The one with other empty lines after it than before.
      result.push(a.gap === common[i].gap ? b : a);
    else if (isSame(a, i) || isSame(b, i)) result.push(isSame(a, i) ? b : a);
    else {
      const { key: was, text } = common[i];
      // On one of them only links followed a renamed file.
      const [words, links] = onlyLinksFollowed(was, b.key)
        ? [a, b]
        : onlyLinksFollowed(was, a.key)
          ? [b, a]
          : [];
      if (words && links) {
        const now = followToo(text, links.text, words.text);
        result.push({ ...words, text: now, key: keyOf(now, words.item) });
      } else leave(i, i + 1, [a], [b]);
    }
  }
  if (!result.length || unclear * 2 > common.length) return;

  // A paragraph both have, put in at different places: once, too.
  const had = new Set(common.map((x) => x.key));
  const isTwice = repeated(result);
  const isNew = new Set([...here.added, ...there.added].flat());
  const shown = new Set(result.filter((x) => !isNew.has(x)).map((x) => x.key));
  const pieces = result.filter((x) => {
    const { key } = x;
    if (!isNew.has(x) || !isTwice.has(key)) return true;
    if (!isUnique(key) || (isShort(x) && !had.has(key))) return true;
    return !shown.has(key) && !!shown.add(key);
  });

  // One that both still have was moved into a passage that isn't on the page.
  const [onPage, ...theirs] = [pieces, both[0], both[1]].map(
    (list) => new Set(list.map((x) => x.key)),
  );
  const isLost = ({ key }: Piece) =>
    isUnique(key) && !onPage.has(key) && theirs.every((keys) => keys.has(key));
  if (common.some(isLost)) return;

  const page = numbered(pieces);
  const markdown = join(page, later === "here" ? both[0] : both[1]);
  const again = cut(markdown);
  if (
    again?.length !== page.length ||
    again.some(({ key }, i) => key !== keyOf(page[i].text, page[i].item)) ||
    !isKeptBy(texts, markdown)
  )
    return;
  return {
    markdown,
    choices,
    hasAll:
      !choices.length &&
      both.every((side, i) => {
        const fresh = pieces.filter((x) => !theirs[i].has(x.key));
        return side!.every(
          (x) => onPage.has(x.key) || fresh.some((y) => isIn(x, y)),
        );
      }),
  };
}

/** Where in a text a choice is: nowhere if the passage was edited since, if the
 *  same words are there twice, or if both are there already. */
function placeOf(pieces: Piece[], { stands, other }: Choice) {
  const [keys, more] = [stands, other].map((x) =>
    (cut(x) ?? []).map((piece) => piece.key),
  );
  const isAt = (at: number, list: string[]) =>
    list.every((key, n) => pieces[at + n]?.key === key);
  const places = pieces.flatMap((_, i) => (isAt(i, keys) ? [i] : []));
  if (!keys.length || places.length !== 1) return;
  const [from] = places;
  const to = from + keys.length;
  return isAt(to, more) ? undefined : { from, to };
}

/** The choices that are still open in a text. */
export function openChoices(markdown: string, choices: Choice[]): Choice[] {
  const pieces = choices.length ? (cut(markdown) ?? []) : [];
  return choices.filter((choice) => placeOf(pieces, choice));
}

/** The text once the writer answered a choice, and the choices that are left.
 *  Whoever calls this saves the text first and then notes those: if it stops
 *  in between, a passage that has both, or the other one, isn't open either.
 *  A choice that isn't open changes nothing. */
export function choose(
  markdown: string,
  choices: Choice[],
  choice: Choice,
  answer: "this" | "other" | "both",
): { markdown: string; choices: Choice[] } {
  const isIt = (x: Choice) => JSON.stringify(x) === JSON.stringify(choice);
  const left = choices.filter((x) => !isIt(x));
  const pieces = cut(markdown) ?? [];
  const place = placeOf(pieces, choice);
  const other = cut(choice.other);
  if (answer === "this" || left.length === choices.length || !place || !other)
    return { markdown, choices: left };
  const { from, to } = place;
  // Its list goes on, or starts as it did.
  const { list, start } = pieces[from];
  const first = answer === "both" ? "on" : start;
  const all = [
    ...pieces.slice(0, answer === "both" ? to : from),
    ...other.map((x, i) =>
      x.list && list ? { ...x, list, start: i ? x.start : first } : x,
    ),
    ...pieces.slice(to),
  ];
  return { markdown: join(numbered(all), pieces), choices: left };
}
