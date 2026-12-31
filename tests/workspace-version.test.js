import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
// workspace.ts reads the desktop bridge from `window` when it loads.
globalThis.window ??= {};
const { validateWorkspace, readBackup, initialWorkspace } =
  await loadTs("workspace.ts");

test("writing saved in a newer format is left alone with a clear reason", () => {
  const current = initialWorkspace(false);
  assert.equal(validateWorkspace(structuredClone(current)).version, 1);
  const newer = { ...structuredClone(current), version: 2, extra: true };
  for (const read of [validateWorkspace, readBackup])
    assert.throws(() => read(structuredClone(newer)), /newer version/);
  // Damaged or unknown data still gets the old answer.
  for (const bad of [
    { ...current, version: 0 },
    { ...current, version: "2" },
  ])
    assert.throws(
      () => validateWorkspace(structuredClone(bad)),
      /invalid or unsupported/,
    );
});

test("a file with deeply nested quotes opens, and one with a part this version doesn't know is refused", () => {
  const current = initialWorkspace(false);
  /** Writing with a second file: `node` inside `depth` quotes. */
  const nested = (depth, node) => {
    let inner = node;
    for (let i = 0; i < depth; i++)
      inner = { type: "blockquote", content: [inner] };
    const content = { type: "doc", content: [inner] };
    const markdown = `${"> ".repeat(depth)}Deep.`;
    const [first] = current.docs;
    return {
      ...current,
      docs: [first, { ...first, id: "deep", markdown, content }],
    };
  };
  const text = {
    type: "paragraph",
    attrs: { id: "p" },
    content: [{ type: "text", text: "Deep." }],
  };
  for (const read of [
    validateWorkspace,
    (value) => readBackup(value).workspace,
  ]) {
    const deep = nested(398, text);
    const { docs } = read(structuredClone(deep));
    assert.equal(
      JSON.stringify(docs[1].content),
      JSON.stringify(deep.docs[1].content),
    );
    // Deeper than this, a browser may not be able to show it.
    assert.throws(
      () => read(structuredClone(nested(399, text))),
      /invalid or unsupported/,
    );
    // A newer version may have written it: read as Markdown and saved again,
    // what only that version knows would be gone.
    for (const depth of [0, 110])
      for (const unknown of [
        { type: "footnote", content: [text] },
        { ...text, content: [{ ...text.content[0], marks: [{ type: "x" }] }] },
      ])
        assert.throws(
          () => read(structuredClone(nested(depth, unknown))),
          /invalid or unsupported/,
        );
  }
});
