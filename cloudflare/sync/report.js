/** The email to the operator: counts and ids of accounts, never an address.
 *  What to do about each is in docs/maintainers/locked-files.md. */
export function reportEmail(
  site,
  { unknown, marks, bytes, left, failed, busy },
) {
  const list = (ids) =>
    [...ids.slice(0, 20), ...(ids.length > 20 ? ["…"] : [])].join("\n");
  return {
    subject: `Faden, ${site} site: look at the locked files`,
    text: [
      bytes && `The files take up ${(bytes / 1e9).toFixed(1)} GB.`,
      busy && "Sync has used up its writing for one day, or nearly.",
      left &&
        `Files no row names, from saves that failed: ${left} found just now. They are deleted in 8 days.`,
      failed && `Parts of the hourly run that failed: ${failed}.`,
      unknown.length &&
        `Files of accounts nobody knows, left alone: ${unknown.length} accounts.\n${list(unknown)}`,
      marks.length &&
        `Marks of deleted accounts that don't fit the database, left alone: ${marks.length}.\n${list(marks)}`,
      "What to do: docs/maintainers/locked-files.md, under The report.",
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}
