import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
// workspace.ts reads the desktop bridge from `window` when it loads.
globalThis.window ??= {};
const { initialWorkspace, validateWorkspace } = await loadTs("workspace.ts");
const { welcomeMarkdown } = await loadTs("welcome.ts");
const { sourceOnlyReason } = await loadTs("markdownPolicy.ts");

test("a new workspace is one welcome document in light, in the usual format", () => {
  const workspace = initialWorkspace(false);
  assert.equal(workspace.version, 1);
  assert.deepEqual(
    workspace.docs.map((d) => [d.title, d.folder, d.markdown]),
    [["Welcome", "", welcomeMarkdown(false)]],
  );
  assert.equal(workspace.activeId, workspace.docs[0].id);
  assert.equal(workspace.settings.appearance.mode, "light");
  const reopened = validateWorkspace(JSON.parse(JSON.stringify(workspace)));
  assert.equal(reopened.docs[0].markdown, welcomeMarkdown(false));
  assert.equal(reopened.settings.appearance.mode, "light");
});

test("the welcome document says where the writing is in the browser and on the desktop", () => {
  const browser = welcomeMarkdown(false);
  const desktop = welcomeMarkdown(true);
  assert.match(browser, /saved in this browser, on this device/);
  assert.doesNotMatch(browser, /computer/);
  assert.match(desktop, /saved on this computer/);
  assert.doesNotMatch(desktop, /browser|offline/);
  for (const text of [browser, desktop]) {
    assert.match(text, /Nothing you write is sent to a server/);
    assert.match(text, /Keep a backup somewhere else/);
    // It opens in the visual editor.
    assert.equal(sourceOnlyReason(text), undefined);
  }
});
