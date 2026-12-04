// The rules behind `npm run lint`: which code may use what. Which files
// belong to which boundary is set in eslint.config.js; this file only reads
// those lists. Each rule has its own name, so eslint-suppressions.json counts
// the old exceptions per rule and file.
//
// Imports are checked by the file they lead to, and globals by scope, in
// every form written with fixed names. An import that leads to no file in
// the repository isn't a boundary matter and is left alone: the type check
// and the build fail on one that doesn't exist.
//
// A guard rail for ordinary code, not a security boundary. Known limits,
// forms nobody writes by accident:
// - a name computed while the app runs: an import of a variable, a global
//   reached through a variable (`const w = window; w.localStorage`) or a
//   computed key (`window["local" + "Storage"]`);
// - globals deeper than one member below `window`, `globalThis` or `self`
//   beyond the lists in eslint.config.js;
// - an import resolved by a rule this file doesn't know (a Vite alias other
//   than "@/", a "paths" entry other than "@/*");
// - one violation swapped for another of the same rule in the same file:
//   eslint-suppressions.json counts, it doesn't name lines;
// - a global taken apart (`const { localStorage } = window`);
// - a `require` made by `createRequire(import.meta.url)`: it is declared in
//   the file, so it is taken for one that loads nothing.
import { statSync } from "node:fs";
import path from "node:path";

const root = path.dirname(import.meta.dirname);

// The file's path from the repository root, with forward slashes.
const relative = (file) => path.relative(root, file).split(path.sep).join("/");

// A list entry is an exact path, or a folder ending in "/**", or "**/*.ext".
function matches(file, pattern) {
  if (pattern.endsWith("/**")) return file.startsWith(pattern.slice(0, -2));
  if (pattern.startsWith("**/*")) return file.endsWith(pattern.slice(4));
  return file === pattern;
}
function inGroup(file, group) {
  if (file === null) return false;
  const any = (list = []) => list.some((pattern) => matches(file, pattern));
  return any(group.files) && !any(group.except);
}

// A path that can't name a file (one with "\0" in it) names none.
function isFile(file) {
  try {
    return statSync(file, { throwIfNoEntry: false })?.isFile();
  } catch {
    return false;
  }
}

// Where an import leads, as a path from the repository root; null for a
// package or anything else outside the repository's files. Found the way
// the build finds it: "@/" is src/ (tsconfig.json), "/" is the repository
// root, a bare name is tried from the root first (tsconfig.json's
// "baseUrl"), a missing extension is added, and ".js" may stand for a ".ts"
// or ".tsx" file.
function target(source, from) {
  const name = source.replace(/[?#].*$/, "");
  let base;
  if (name.startsWith("@/")) base = path.join(root, "src", name.slice(2));
  else if (name.startsWith("/")) base = path.join(root, name);
  else if (name.startsWith(".")) base = path.resolve(path.dirname(from), name);
  else base = path.join(root, name);
  const tries = [
    "",
    ".ts",
    ".tsx",
    ".d.ts",
    ".js",
    "/index.ts",
    "/index.tsx",
    "/index.js",
  ].map((end) => base + end);
  const script = base.match(/^(.*)\.(js|jsx|mjs|cjs)$/);
  if (script) {
    const ts = { js: ".ts", jsx: ".tsx", mjs: ".mts", cjs: ".cts" }[script[2]];
    tries.push(script[1] + ts, script[1] + ".tsx");
  }
  const found = tries.find(isFile);
  return found ? relative(found) : null;
}

// A string written out in full: a literal, or a template with nothing in it.
function fixed(node) {
  if (node?.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0].value.cooked;
  return null;
}

const isTypeOnly = (node) =>
  node.importKind === "type" ||
  node.exportKind === "type" ||
  (node.specifiers?.length > 0 &&
    node.specifiers.every(
      (specifier) =>
        specifier.importKind === "type" || specifier.exportKind === "type",
    ));

// Calls `check(source, typeOnly, node)` for every import, re-export,
// import(), import type and require() of a fixed name. A `require` the file
// declares itself isn't the module loader.
function imports(context, check) {
  const found = (source, typeOnly, node) => {
    const name = fixed(source);
    if (name !== null) check(name, typeOnly, node);
  };
  const declaration = (node) => found(node.source, isTypeOnly(node), node);
  return {
    ImportDeclaration: declaration,
    ExportNamedDeclaration: declaration,
    ExportAllDeclaration: declaration,
    ImportExpression: (node) => found(node.source, false, node),
    TSImportType: (node) =>
      found(node.source ?? node.argument?.literal, true, node),
    TSExternalModuleReference: (node) =>
      found(node.expression, node.parent.importKind === "type", node),
    CallExpression(node) {
      const { callee } = node;
      if (callee.type !== "Identifier" || callee.name !== "require") return;
      const declared = context.sourceCode
        .getScope(node)
        .references.find((reference) => reference.identifier === callee)
        ?.resolved?.defs.length;
      if (!declared) found(node.arguments[0], false, node);
    },
  };
}

// The names a global is read by, from the outside in: `window.navigator.
// storage` is read as "window", then "navigator" and "navigator.storage".
// `window`, `globalThis` and `self` lead to the other globals.
const GLOBAL_OBJECTS = ["window", "globalThis", "self"];
// TypeScript's `x!`, `x as T`, `x satisfies T`, `<T>x`, and `x?.` around a
// chain, change nothing about what is read.
const WRAPPERS = [
  "TSNonNullExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "ChainExpression",
];
function unwrapped(node) {
  while (
    WRAPPERS.includes(node.parent?.type) &&
    node.parent.expression === node
  )
    node = node.parent;
  return node;
}
function property(read) {
  const node = unwrapped(read);
  const parent = node.parent;
  if (parent?.type !== "MemberExpression" || parent.object !== node)
    return null;
  if (!parent.computed) return parent.property.name;
  return fixed(parent.property);
}
function readings(identifier) {
  const names = [];
  let name = identifier.name;
  let node = identifier;
  for (;;) {
    const next = property(node);
    names.push({ name, member: next === null ? null : `${name}.${next}` });
    if (!GLOBAL_OBJECTS.includes(name) || next === null) return names;
    name = next;
    node = unwrapped(node).parent;
  }
}

// Calls `check(names, node)` for every value use of a global the file
// doesn't declare itself; `names` as readings() gives them. The linter
// knows the language's own globals, such as `globalThis`, and has them in
// scope; every other global is unknown to it.
function globals(context, check) {
  return {
    "Program:exit"(program) {
      const scope = context.sourceCode.getScope(program);
      const builtIn = scope.variables.filter(({ defs }) => defs.length === 0);
      const uses = [
        ...scope.through,
        ...builtIn.flatMap(({ references }) => references),
      ];
      for (const reference of uses)
        if (!reference.isTypeReference)
          check(readings(reference.identifier), reference.identifier);
    },
  };
}

function rule(description, create) {
  return {
    meta: { type: "problem", docs: { description }, schema: [] },
    create(context) {
      const boundaries = context.settings.boundaries;
      const file = relative(context.filename);
      return create(context, file, boundaries);
    },
  };
}

const merge = (...visitors) => {
  const all = {};
  for (const visitor of visitors)
    for (const [key, run] of Object.entries(visitor)) {
      const before = all[key];
      all[key] = before ? (node) => (before(node), run(node)) : run;
    }
  return all;
};

export const rules = {
  // R1. Core is pure.
  "core-is-pure": rule(
    "Core code uses no screen and no platform",
    (context, file, b) => {
      if (!inGroup(file, b.core)) return {};
      const report = (node, what) =>
        context.report({ node, message: `Core code may not use ${what}.` });
      return merge(
        {
          Program(node) {
            if (file.endsWith(".tsx"))
              context.report({
                node,
                message: "Core code may not be a screen file (.tsx).",
              });
          },
        },
        imports(context, (source, typeOnly, node) => {
          const to = target(source, context.filename);
          if (to === null) {
            if (source === "@tiptap/core" && typeOnly) return;
            if (b.coreBannedPackages.some((name) => matches(source, name)))
              report(node, `"${source}"`);
            return;
          }
          if (to.endsWith(".tsx")) report(node, `the screen file "${source}"`);
          else if (!inGroup(to, b.core))
            report(node, `"${source}", which is outside the core`);
        }),
        globals(context, (names, node) => {
          const banned = names.find(({ name }) =>
            b.coreBannedGlobals.includes(name),
          );
          if (banned) report(node, `"${banned.name}"`);
        }),
      );
    },
  ),

  // R2. One place for the platform.
  "one-place-for-platform": rule(
    "Only platform code uses the platform",
    (context, file, b) => {
      if (inGroup(file, b.platform) || !file.startsWith("src/")) return {};
      const report = (node, what) =>
        context.report({
          node,
          message: `Only platform code may use ${what}.`,
        });
      return merge(
        imports(context, (source, typeOnly, node) => {
          if (source === "idb-keyval") return report(node, `"${source}"`);
          const to = target(source, context.filename);
          if (to === "src/desktop.ts" && !typeOnly)
            report(node, "the desktop bridge");
        }),
        globals(context, (names, node) => {
          for (const { name, member } of names) {
            if (b.platformGlobals.includes(name))
              return report(node, `"${name}"`);
            if (b.platformMembers.includes(member))
              return report(node, `"${member}"`);
          }
        }),
      );
    },
  ),

  // R3. UI does not reach into storage.
  "ui-not-storage": rule(
    "Screen code does not import storage",
    (context, file, b) => {
      if (!inGroup(file, b.ui)) return {};
      return imports(context, (source, typeOnly, node) => {
        if (typeOnly) return;
        const to = target(source, context.filename);
        if (inGroup(to, b.storage))
          context.report({
            node,
            message: `Screen code may not import "${source}"; it goes through the session or the platform.`,
          });
      });
    },
  ),

  // R4. Platform does not import UI.
  "platform-not-ui": rule(
    "Platform code does not import screen code",
    (context, file, b) => {
      if (!inGroup(file, b.platform)) return {};
      return imports(context, (source, _typeOnly, node) => {
        const to = target(source, context.filename);
        if (inGroup(to, b.ui) || to?.startsWith("src/components/"))
          context.report({
            node,
            message: `Platform code may not import "${source}".`,
          });
      });
    },
  ),

  // R5. desktop/ and src/ do not import each other.
  "desktop-apart": rule(
    "desktop/ and src/ do not import each other",
    (context, file) => {
      const other = file.startsWith("desktop/")
        ? "src/"
        : file.startsWith("src/")
          ? "desktop/"
          : null;
      if (!other) return {};
      return imports(context, (source, _typeOnly, node) => {
        if (target(source, context.filename)?.startsWith(other))
          context.report({
            node,
            message: `Code in ${file.split("/")[0]}/ may not import "${source}".`,
          });
      });
    },
  ),
};
