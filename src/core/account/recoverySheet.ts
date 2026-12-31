// What the writer keeps of a recovery key: a text file, or a printed page. The
// same words in both, accepted by the owner. Neither names the account.

export type RecoverySheet = {
  /** Seven groups of four, with hyphens. */
  code: string;
  /** Tells it from an older or newer one. */
  number: number;
  /** With the time of day: a key that was never confirmed has the number of the
   *  next one. */
  date: string;
  /** For the file's name: "14.20". */
  time: string;
};

const TITLE = "Faden recovery key";
const WORDS = [
  "Opens your writing if you lose your devices. Keep it where only you can find it.",
  "If you lose this key and your devices, nobody can open your writing, not even us.",
  "To use it, sign in to Faden and choose “Use your recovery key”.",
  "0 is always zero and 1 is always one. The letters I, L, O and U are never used.",
];
export const sheetName = ({ number, time }: RecoverySheet) =>
  `${TITLE} ${number}, ${time}`;

export const sheetText = ({ code, number, date }: RecoverySheet) =>
  [TITLE, code, `Key number ${number}\n${date}`, ...WORDS].join("\n\n") + "\n";

/** A page of its own. `mark`: Faden's logo, as SVG. */
export function sheetPage(sheet: RecoverySheet, mark: string) {
  const { code, number, date } = sheet;
  const groups = code.split("-").map((group) => `<span>${group}</span>`);
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>${sheetName(sheet)}</title>
<style>
@page { margin: 2cm; }
body { margin: 0; color: #1f1e1a; background: #fff; font: 15px/1.6 Arial, "Liberation Sans", sans-serif; }
svg { display: block; height: 26px; }
h1 { margin: 56px 0 26px; font-size: 24px; line-height: 1.2; }
.key { display: grid; grid-template-columns: repeat(4, max-content); gap: 10px 30px; padding: 22px 0; border: solid #cfccc2; border-width: 1px 0; font: 26px/1.5 ui-monospace, Menlo, Consolas, "Liberation Mono", monospace; letter-spacing: 0.04em; }
.number { margin: 18px 0 40px; font-size: 14px; color: #55534b; }
p { margin: 0 0 14px; max-width: 420px; }
</style>
${mark}
<h1>${TITLE}</h1>
<div class="key">${groups.join("")}</div>
<div class="number">Key number ${number}<br>${date}</div>
${WORDS.map((words) => `<p>${words}</p>`).join("\n")}
</html>
`;
}
