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
