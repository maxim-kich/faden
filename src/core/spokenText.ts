// How dictated words join the text around them. Plain strings: no editor,
// no browser.

/** A language to dictate in. `code` is stored and given to the voice. */
export type SpokenLanguage = { code: string; short: string; name: string };
const NAMES: Record<string, string> = {
  bs: "Bosanski",
  cs: "Čeština",
  da: "Dansk",
  de: "Deutsch",
  et: "Eesti",
  en: "English",
  es: "Español",
  fr: "Français",
  hr: "Hrvatski",
  is: "Íslenska",
  it: "Italiano",
  lv: "Latviešu",
  lt: "Lietuvių",
  hu: "Magyar",
  nl: "Nederlands",
  no: "Norsk",
  pl: "Polski",
  pt: "Português",
  ro: "Română",
  sq: "Shqip",
  sk: "Slovenčina",
  sl: "Slovenščina",
  fi: "Suomi",
  sv: "Svenska",
  tr: "Türkçe",
  el: "Ελληνικά",
  be: "Беларуская",
  bg: "Български",
  mk: "Македонски",
  ru: "Русский",
  sr: "Српски",
  uk: "Українська",
};
/** All that can be chosen, by their own names: languages that put spaces
 *  between words and read from left to right, as `joinSpoken` does. */
export const SPOKEN_LANGUAGES: readonly SpokenLanguage[] = Object.entries(
  NAMES,
).map(([code, name]) => ({
  code,
  // The country's letters, as Ukrainians know it.
  short: code === "uk" ? "UA" : code.toUpperCase(),
  name,
}));
export const spokenLanguage = (code: string) =>
  SPOKEN_LANGUAGES.find((language) => language.code === code)!;

/** Words that lose the capital a voice gives the start of every phrase, in
 *  the middle of a sentence. Any other word may be a name, or a German noun,
 *  and keeps it. */
const EVERYDAY = new Set(
  (
    "a an the and but or so because that this these those he she it we they " +
    "you his her its their my your our in on at to of for from with without " +
    "by as if when while then there where who which what how not no nobody " +
    "was were is are had has have will would could " +
    "der die das den dem ein eine einen einem einer und aber oder denn weil " +
    "dass er es wir ihr sein seine ihre im am an auf aus bei mit nach von vor " +
    "zu zum zur für über unter durch ohne wenn als wie wo wer was nicht kein " +
    "war hatte ist hat " +
    "і й та але або що щоб як коли де хто він вона воно вони ми ви його її їх " +
    "в у на з із до для без під над за по від не ні це був була були"
  ).split(" "),
);

const lower = (words: string) => words.charAt(0).toLowerCase() + words.slice(1);
const upper = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/**
 * The spoken words as they go into the paragraph between `before` and
 * `after`: with a space on each side where one is missing, a capital at the
 * start of a sentence and none in the middle of one. Over words the writer
 * selected (`replaced`), they take those words' capital, and no full stop
 * those didn't have, and stand where those stood.
 */
export function joinSpoken(
  words: string,
  place: {
    before: string;
    after: string;
    language: string;
    replaced?: string;
  },
): { lead: string; text: string; trail: string } {
  const { before, after, language, replaced } = place;
  let text = words;
  const lead =
    !replaced &&
    before &&
    !/[\s([{“„«‘—–/-]$/.test(before) &&
    !/^[,.!?;:…)\]]/.test(text)
      ? " "
      : "";
  if (/(^|[.!?…]["”»’)]*)\s*$/.test(before)) text = upper(text);
  else if (replaced) {
    const wasLower = replaced[0] !== replaced[0].toUpperCase();
    if (wasLower && language !== "de" && !/^I\b/.test(text)) text = lower(text);
  } else {
    const first = /^[\p{L}’']+/u.exec(text)?.[0].toLowerCase();
    if (first && EVERYDAY.has(first)) text = lower(text);
  }
  if (replaced && after && !/[.,!?…;:]$/.test(replaced))
    text = text.replace(/[.,!?…]+$/, "");
  const joins = !replaced && /^[\p{L}\p{N}([{“„«]/u.test(after);
  return { lead, text, trail: joins ? " " : "" };
}

/** The nearest place between words: `offset`, or an end of the word it is
 *  in the middle of. */
export function betweenWords(text: string, offset: number): number {
  const back = /[\p{L}\p{N}’']*$/u.exec(text.slice(0, offset))![0].length;
  const on = /^[\p{L}\p{N}’']*/u.exec(text.slice(offset))![0].length;
  if (!back || !on) return offset;
  return back < on ? offset - back : offset + on;
}
