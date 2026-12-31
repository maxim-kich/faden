// Links that followed renamed or moved files (`rewriteDocumentLinks`), told from
// what somebody wrote. Only sync asks (src/sync/), so the start doesn't load it.

/** Where a link goes, after what stands before it: "](", "](<" or "[name]:" at
 *  the start of a line. */
const LINK_TARGET =
  /(\]\(<)([^<>\n]+)|(\]\(|^[ \t>]*\[[^\]\n]+\]:[ \t]*)((?:[^\s()<>]+|\([^\s()<>]*\))+)/m;
/** The path in a link that stays in the app, and what follows it. */
const LINK_PATH = /^(?![a-z][a-z\d+.-]*:|\/\/)([^?#]+)(.*)$/i;
/** Whether `after` is `before` with links that followed renamed or moved files,
 *  and nothing else was changed. It only compares, as both may be long: a
 *  link to a file that was changed by hand looks the same. */
export function onlyLinksFollowed(before: string, after: string): boolean {
  const [was, is] = [before, after].map((text) => text.split(LINK_TARGET));
  const followed = (from: string | undefined, to: string | undefined) => {
    const [a, b] = [from, to].map((x) => x?.match(LINK_PATH));
    return !!a && !!b && /\.md$/i.test(b[1]) && a[2] === b[2];
  };
  return (
    was.length === is.length &&
    // Of each five, the third and the fifth are targets.
    was.every(
      (part, i) =>
        part === is[i] ||
        (i % 5 > 0 && (i % 5) % 2 === 0 && followed(part, is[i])),
    )
  );
}
/** `text` with its links following as they did from `before` to `after`, which
 *  differ in nothing else (`onlyLinksFollowed`). */
export function followToo(before: string, after: string, text: string): string {
  const [was, is, parts] = [before, after, text].map((x) =>
    x.split(LINK_TARGET),
  );
  const isTarget = (part: string, i: number) =>
    !!part && (i % 5 === 2 || i % 5 === 4);
  const [from, to] = [was.filter(isTarget), is.filter(isTarget)];
  // One after the other: two may go to the same file, and only one follow.
  let next = 0;
  return parts
    .map((part, i) => {
      if (!isTarget(part, i)) return part;
      const after = from.indexOf(part, next);
      const n = after < 0 ? from.indexOf(part) : after;
      if (n < 0) return part;
      next = n + 1;
      return to[n];
    })
    .join("");
}
