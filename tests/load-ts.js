// Loads a TypeScript module from src/ for the Node test runner: relative
// imports are transpiled the same way, packages resolve from node_modules.
import { existsSync, readFileSync } from "node:fs";
import module from "node:module";
import ts from "typescript";
const plain = new Map();
const transpiled = new Map();
/** Changed modules by the short addresses they are imported by, the same one for
 *  the same text. An address with all of a module in it holds those of its
 *  imports too, and gets very long. Before Node 22.15 there is only that one. */
const sources = new Map();
const addresses = new Map();
const PREFIX = "faden-test:";
module.registerHooks?.({
  resolve: (name, context, next) =>
    name.startsWith(PREFIX)
      ? { url: name, format: "module", shortCircuit: true }
      : next(name, context),
  load: (url, context, next) =>
    url.startsWith(PREFIX)
      ? {
          format: "module",
          source: sources.get(url.split("#")[0]),
          shortCircuit: true,
        }
      : next(url, context),
});
function addressOf(source, isChanged) {
  if (!isChanged || !module.registerHooks)
    return `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
  if (!addresses.has(source)) {
    addresses.set(source, `${PREFIX}${sources.size}`);
    sources.set(addresses.get(source), source);
  }
  return addresses.get(source);
}
function transpile(code) {
  if (!transpiled.has(code))
    transpiled.set(
      code,
      ts.transpileModule(code, {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ES2022,
        },
      }).outputText,
    );
  return transpiled.get(code);
}
/** `changes`: lines to change in some files, for `loadChanged`. */
function url(file, changes = [], cache = plain) {
  if (cache.has(file.href)) return cache.get(file.href);
  if (file.pathname.endsWith(".json"))
    return `data:text/javascript,export default ${encodeURIComponent(readFileSync(file, "utf8"))}`;
  let code = readFileSync(file, "utf8");
  for (const { path, from, to } of changes)
    if (file.pathname.endsWith(`/src/${path}`)) {
      if (code.split(from).length !== 2)
        throw Error(`${path} must have this once: ${from}`);
      code = code.replace(from, () => to);
    }
  const source = transpile(code)
    .replace(/from "([^"]+)"/g, (_, name) =>
      name.startsWith(".")
        ? `from ${JSON.stringify(url(new URL(name.endsWith(".json") ? name : `${name}.ts`, file), changes, cache))}`
        : `from ${JSON.stringify(import.meta.resolve(name))}`,
    )
    // A module loaded on demand, as `import("./name")`, the same way.
    .replace(/import\("(\.[^"]+)"\)/g, (call, name) => {
      const target = new URL(`${name}.ts`, file);
      return existsSync(target)
        ? `import(${JSON.stringify(url(target, changes, cache))})`
        : call;
    });
  const result = addressOf(source, changes.length > 0);
  cache.set(file.href, result);
  return result;
}
/** With a `copy`, an instance of its own, as another tab has. */
export const loadTs = (path, copy = "") =>
  import(
    url(new URL(`../src/${path}`, import.meta.url)) + (copy && `#${copy}`)
  );
/** A module as it would be with some lines changed, in it or in a module it
 *  imports: to see that a check notices a rule that is missing. Throws if a
 *  line isn't there. `cache`: for several modules with the same changes. */
export const loadChanged = (path, changes, cache = new Map()) =>
  import(url(new URL(`../src/${path}`, import.meta.url), changes, cache));
