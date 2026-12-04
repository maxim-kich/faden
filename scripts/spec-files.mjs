/**
 * The spec files that `names` (any part of their path) stand for. Throws for
 * a name that matches none: Playwright only says so when none of them does,
 * and it also matches the folders above the checkout. Throws for a line too:
 * it can match no test, which Playwright also ignores next to another name.
 */
export function specFiles(names, files) {
  const found = names.flatMap((name) => {
    if (/:\d+$/.test(name))
      throw new Error(
        `The quick check runs whole spec files: leave out the line in "${name}".`,
      );
    const part = name.replace(/^\.\//, "").toLowerCase();
    const matches = files.filter((file) => file.toLowerCase().includes(part));
    if (!part || !matches.length)
      throw new Error(`No browser spec file matches "${name}".`);
    return matches;
  });
  for (const spec of found) {
    const only = new RegExp(pattern(spec), "i");
    if (files.filter((file) => only.test(`/${file}`)).length > 1)
      throw new Error(
        `Playwright can't tell "${spec}" from another spec file.`,
      );
  }
  return [...new Set(found)];
}

/** Playwright takes patterns, not names: one for exactly this spec file. */
export const pattern = (spec) =>
  "/" + spec.replace(/[[\]{}()*+?.\\^$|]/g, "\\$&") + "$";
