import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import ts from "typescript";

async function richExtensions() {
  const compile = (file) => {
    const compiled = ts
      .transpileModule(readFileSync(file, "utf8"), {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      })
      .outputText.replace(/from "([^"]+)"/g, (_, name) => {
        const local = name.startsWith("@/")
          ? new URL(`../src/${name.slice(2)}`, import.meta.url)
          : name.startsWith(".")
            ? new URL(name, file)
            : null;
        if (local) {
          const path = [".tsx", ".ts", ""]
            .map((ext) => new URL(local.href + ext))
            .find((url) => existsSync(url) && !/\/$/.test(url.pathname));
          return `from "${compile(path)}"`;
        }
        return `from ${JSON.stringify(import.meta.resolve(name))}`;
      });
    return `data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`;
  };
  return import(compile(new URL("../src/richExtensions.tsx", import.meta.url)));
}

test("safe clipboard HTML retains an image destination, alt text and title", async (t) => {
  // No resource loading is enabled. The copied fragment itself must contain
  // no img/src attributes, so even an attached clipboard preview cannot fetch.
  const dom = new JSDOM("<html><body></body></html>", {
    url: "http://localhost",
  });
  const globals = [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "Element",
    "Node",
    "DOMParser",
    "MutationObserver",
    "getComputedStyle",
  ];
  const previous = new Map(
    globals.map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  const editors = [];
  for (const key of globals)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value:
        key === "getComputedStyle"
          ? dom.window.getComputedStyle.bind(dom.window)
          : dom.window[key],
    });
  t.after(() => {
    for (const editor of editors) editor.destroy();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    dom.window.close();
  });

  const { baseExtensions } = await richExtensions();
  const { Editor } = await import("@tiptap/core");
  const { DOMSerializer } = await import("@tiptap/pm/model");
  const original = new Editor({
    extensions: baseExtensions(),
    content: '![Author image](https://example.invalid/photo.png "Image title")',
    contentType: "markdown",
  });
  editors.push(original);
  const clipboard = document.createElement("div");
  clipboard.appendChild(
    DOMSerializer.fromSchema(original.schema).serializeFragment(
      original.state.doc.content,
    ),
  );
  assert.equal(clipboard.querySelector("img, [src]"), null);
  assert.equal(
    clipboard.querySelector("[data-image-src]")?.getAttribute("data-image-src"),
    "https://example.invalid/photo.png",
  );

  const pasted = new Editor({
    extensions: baseExtensions(),
    content: clipboard.innerHTML,
  });
  editors.push(pasted);
  assert.deepEqual(pasted.getJSON(), original.getJSON());
  assert.equal(pasted.getMarkdown(), original.getMarkdown());
});

test("prose prices open in the visual editor and survive a lossless round trip", async (t) => {
  const dom = new JSDOM("<html><body></body></html>", {
    url: "http://localhost",
  });
  const globals = [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "Element",
    "Node",
    "DOMParser",
    "MutationObserver",
  ];
  const previous = new Map(
    globals.map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  for (const key of globals)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  t.after(() => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    dom.window.close();
  });
  const { convertedMarkdown } = await richExtensions();
  const policy = readFileSync(
    new URL("../src/markdownPolicy.ts", import.meta.url),
    "utf8",
  );
  const { sourceOnlyReason, markdownEquivalent } = await import(
    `data:text/javascript;base64,${Buffer.from(
      ts
        .transpileModule(policy, {
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ES2022,
          },
        })
        .outputText.replace(
          'from "marked"',
          `from ${JSON.stringify(import.meta.resolve("marked"))}`,
        ),
    ).toString("base64")}`
  );
  for (const prose of [
    "It cost $20.",
    "Between $5 and $10, or $5-$10.",
    "- Budget: $1,200\n- Rent: $800",
  ]) {
    assert.equal(sourceOnlyReason(prose), undefined, prose);
    const output = convertedMarkdown(prose);
    assert.ok(markdownEquivalent(prose, output), `${prose} -> ${output}`);
  }
});
