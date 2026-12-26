// Loads a TypeScript module from src/ for the Node test runner: relative
// imports are transpiled the same way, packages resolve from node_modules.
import { existsSync, readFileSync } from "node:fs";
import ts from "typescript";
const cache = new Map();
function url(file) {
  if (cache.has(file.href)) return cache.get(file.href);
  if (file.pathname.endsWith(".json"))
    return `data:text/javascript,export default ${encodeURIComponent(readFileSync(file, "utf8"))}`;
  const source = ts
    .transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
      },
    })
    .outputText.replace(/from "([^"]+)"/g, (_, name) =>
      name.startsWith(".")
        ? `from ${JSON.stringify(url(new URL(name.endsWith(".json") ? name : `${name}.ts`, file)))}`
        : `from ${JSON.stringify(import.meta.resolve(name))}`,
    )
    // A module loaded on demand, as `import("./name")`, the same way.
    .replace(/import\("(\.[^"]+)"\)/g, (call, name) => {
      const target = new URL(`${name}.ts`, file);
      return existsSync(target)
        ? `import(${JSON.stringify(url(target))})`
        : call;
    });
  const result = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
  cache.set(file.href, result);
  return result;
}
/** With a `copy`, an instance of its own, as another tab has. */
export const loadTs = (path, copy = "") =>
  import(
    url(new URL(`../src/${path}`, import.meta.url)) + (copy && `#${copy}`)
  );
