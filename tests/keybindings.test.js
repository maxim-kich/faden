import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const {
  COMMANDS,
  assignBinding,
  bindingFromEvent,
  bindingProblem,
  commandOffered,
  eventKey,
  fixedShortcuts,
  formatBinding,
  isCustom,
  matchesBinding,
  normalizeBinding,
  parseBinding,
  resetBinding,
  resolveKeybindings,
  sanitizeKeybindings,
} = await loadTs("keybindings.ts");

const press = (key, code, mods = {}) => ({
  key,
  code,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

test("bindings are read and written in one form", () => {
  assert.equal(normalizeBinding("Shift+Mod+F"), "mod+shift+f");
  assert.equal(normalizeBinding("alt+mod+shift+h"), "mod+alt+shift+h");
  assert.equal(normalizeBinding("mod+,"), "mod+,");
  assert.equal(normalizeBinding("mod+plus"), "mod+plus");
  assert.equal(normalizeBinding("mod+shift+enter"), "mod+shift+enter");
  for (const bad of ["", "mod+", "mod+mod+f", "hyper+f", "mod+ff", 3, null])
    assert.equal(parseBinding(bad), null, String(bad));
});

test("shortcuts show as ⌘ symbols on a Mac and named keys elsewhere", () => {
  assert.equal(formatBinding("mod+shift+f", true), "⌘⇧F");
  assert.equal(formatBinding("mod+shift+f", false), "Ctrl+Shift+F");
  assert.equal(formatBinding("mod+alt+shift+h", true), "⌘⌥⇧H");
  assert.equal(formatBinding("mod+alt+shift+h", false), "Ctrl+Alt+Shift+H");
  assert.equal(formatBinding("mod+shift+enter", true), "⌘⇧Enter");
  assert.equal(formatBinding("alt+arrowleft", false), "Alt+←");
  assert.equal(formatBinding("mod+ctrl+k", true), "⌘⌃K");
  assert.equal(formatBinding("meta+k", false), "Meta+K");
  assert.equal(formatBinding("mod+,", false), "Ctrl+,");
  assert.equal(formatBinding("f5", false), "F5");
  assert.equal(formatBinding(null, true), "");
});

test("a key press gives the same binding to record and to match", () => {
  // ⌘ on a Mac, Ctrl elsewhere.
  assert.equal(
    bindingFromEvent(press("f", "KeyF", { metaKey: true }), true),
    "mod+f",
  );
  assert.equal(
    bindingFromEvent(press("f", "KeyF", { ctrlKey: true }), false),
    "mod+f",
  );
  assert.equal(
    bindingFromEvent(press("f", "KeyF", { ctrlKey: true }), true),
    "ctrl+f",
  );
  assert.equal(
    bindingFromEvent(press("f", "KeyF", { metaKey: true }), false),
    "mod+f",
  );
  // ⌥F types ƒ on a Mac; the key's position says F.
  assert.equal(
    bindingFromEvent(press("ƒ", "KeyF", { metaKey: true, altKey: true }), true),
    "mod+alt+f",
  );
  // Shift makes a capital, or the key's other character.
  assert.equal(
    bindingFromEvent(
      press("L", "KeyL", { ctrlKey: true, shiftKey: true }),
      false,
    ),
    "mod+shift+l",
  );
  assert.equal(
    bindingFromEvent(
      press("<", "Comma", { ctrlKey: true, shiftKey: true }),
      false,
    ),
    "mod+shift+,",
  );
  assert.equal(
    bindingFromEvent(
      press("!", "Digit1", { ctrlKey: true, shiftKey: true }),
      false,
    ),
    "mod+shift+1",
  );
  // Layouts without Latin letters use the key's position; punctuation on
  // other layouts is what it types.
  assert.equal(eventKey(press("о", "KeyJ")), "j");
  assert.equal(eventKey(press(",", "KeyM")), ",");
  assert.equal(eventKey(press(" ", "Space")), "space");
  assert.equal(eventKey(press("ArrowLeft", "ArrowLeft")), "arrowleft");
  // A modifier on its own isn't a shortcut yet.
  assert.equal(
    bindingFromEvent(press("Shift", "ShiftLeft", { shiftKey: true }), false),
    null,
  );
  assert.equal(
    bindingFromEvent(press("Meta", "MetaLeft", { metaKey: true }), true),
    null,
  );
  // Matching asks for exactly these modifiers.
  const ctrlF = press("f", "KeyF", { ctrlKey: true });
  assert.ok(matchesBinding(ctrlF, "mod+f", false));
  assert.ok(!matchesBinding(ctrlF, "mod+shift+f", false));
  assert.ok(
    !matchesBinding({ ...ctrlF, shiftKey: true, key: "F" }, "mod+f", false),
  );
  assert.ok(!matchesBinding(ctrlF, null, false));
});

test("a character typed with AltGr never fires a shortcut", () => {
  const altGr = (key, code, extra = {}) =>
    press(key, code, { ctrlKey: true, altKey: true, ...extra });
  const withAltGraph = (event) => ({
    ...event,
    getModifierState: (k) => k === "AltGraph",
  });
  // US-International on Windows: AltGr+P types ö.
  assert.ok(!matchesBinding(altGr("ö", "KeyP"), "mod+alt+p", false));
  assert.ok(
    !matchesBinding(withAltGraph(altGr("ö", "KeyP")), "mod+alt+p", false),
  );
  // German: AltGr+M types µ; AltGr+Q types @, even when the browser says
  // AltGraph only.
  assert.ok(!matchesBinding(altGr("µ", "KeyM"), "mod+alt+m", false));
  assert.ok(
    !matchesBinding(withAltGraph(altGr("@", "KeyQ")), "mod+alt+q", false),
  );
  // Polish programmer: AltGr+O types ó, AltGr+L types ł.
  assert.ok(!matchesBinding(altGr("ó", "KeyO"), "mod+alt+o", false));
  assert.ok(!matchesBinding(altGr("ł", "KeyL"), "mod+alt+l", false));
  // The real shortcut still works: Ctrl+Alt+P on Windows and Linux, ⌘⌥P on
  // a Mac (⌥P alone types π and is no shortcut), and Ctrl+Alt+π on a
  // Greek layout, by the key's position: a letter of another alphabet.
  assert.ok(matchesBinding(altGr("p", "KeyP"), "mod+alt+p", false));
  assert.ok(
    matchesBinding(
      press("π", "KeyP", { metaKey: true, altKey: true }),
      "mod+alt+p",
      true,
    ),
  );
  assert.ok(
    !matchesBinding(press("π", "KeyP", { altKey: true }), "mod+alt+p", true),
  );
  assert.ok(matchesBinding(altGr("π", "KeyP"), "mod+alt+p", false));
});

test("on a Mac every ⌥ shortcut works, even when the browser reports AltGraph", () => {
  // Firefox on a Mac may say AltGraph while Option is held.
  const firefoxMac = (key, code, mods) => ({
    ...press(key, code, mods),
    getModifierState: (k) => k === "AltGraph",
  });
  const cmdOpt = { metaKey: true, altKey: true };
  for (const [binding, key, code, mods] of [
    ["mod+alt+p", "π", "KeyP", cmdOpt],
    ["mod+alt+m", "µ", "KeyM", cmdOpt],
    ["mod+alt+f", "ƒ", "KeyF", cmdOpt],
    ["mod+alt+shift+h", "Ó", "KeyH", { ...cmdOpt, shiftKey: true }],
    ["mod+alt+1", "¡", "Digit1", cmdOpt],
    ["mod+alt+c", "ç", "KeyC", cmdOpt],
    ["alt+arrowleft", "ArrowLeft", "ArrowLeft", { altKey: true }],
  ])
    assert.ok(
      matchesBinding(firefoxMac(key, code, mods), binding, true),
      binding,
    );
});

test("what the Keybindings setting records outside a Mac also fires", () => {
  const ctrlAlt = (key, code, extra = {}) =>
    press(key, code, { ctrlKey: true, altKey: true, ...extra });
  const space = ctrlAlt(" ", "Space");
  assert.equal(bindingFromEvent(space, false), "mod+alt+space");
  assert.ok(matchesBinding(space, "mod+alt+space", false));
  // A non-breaking space typed with AltGr+Space is typed, not taken.
  assert.ok(
    !matchesBinding(ctrlAlt("\u00a0", "Space"), "mod+alt+space", false),
  );
  const shiftOne = ctrlAlt("!", "Digit1", { shiftKey: true });
  assert.equal(bindingFromEvent(shiftOne, false), "mod+alt+shift+1");
  assert.ok(matchesBinding(shiftOne, "mod+alt+shift+1", false));
});

test("defaults differ only where a Mac needs it", () => {
  const macKeys = resolveKeybindings(undefined, true);
  const other = resolveKeybindings(undefined, false);
  assert.equal(macKeys.replace, "mod+alt+f");
  assert.equal(other.replace, "mod+h");
  assert.equal(other.find, "mod+f");
  assert.equal(other.typewriter, "mod+shift+l");
  // No two commands share a default.
  for (const resolved of [macKeys, other]) {
    const keys = Object.values(resolved);
    assert.equal(new Set(keys).size, keys.length);
  }
  // Every command has a default that it's allowed to have.
  for (const c of COMMANDS)
    for (const m of [true, false])
      for (const desktop of [true, false])
        assert.equal(
          bindingProblem(resolveKeybindings(undefined, m)[c.id], {
            mac: m,
            desktop,
          }),
          null,
          `${c.id} mac=${m} desktop=${desktop}`,
        );
});

test("keys another command uses swap with this command's keys", () => {
  let o = assignBinding(undefined, "find", "mod+j", false);
  assert.deepEqual(o, { find: "mod+j" });
  assert.equal(resolveKeybindings(o, false).find, "mod+j");
  assert.ok(isCustom(o, "find", false));
  // Go to file's keys go to Find; Go to file takes Find's ⌘J.
  o = assignBinding(o, "find", "mod+o", false);
  assert.deepEqual(o, { find: "mod+o", quickOpen: "mod+j" });
  const r = resolveKeybindings(o, false);
  assert.equal(r.find, "mod+o");
  assert.equal(r.quickOpen, "mod+j");
  assert.ok(isCustom(o, "quickOpen", false));
  // Resetting Find frees ⌘O; Go to file keeps ⌘J until it's reset too.
  o = resetBinding(o, "find", false);
  assert.deepEqual(o, { quickOpen: "mod+j" });
  o = resetBinding(o, "quickOpen", false);
  assert.equal(o, undefined);
  // Resetting to a default another command has swaps back.
  o = assignBinding(undefined, "focusMode", "mod+k", false);
  assert.deepEqual(o, { focusMode: "mod+k", link: "mod+shift+f" });
  o = resetBinding(o, "link", false);
  assert.equal(o, undefined);
  // A command without keys (from a backup) gives none in a swap, and can
  // be given keys again.
  o = assignBinding(undefined, "link", null, false);
  assert.deepEqual(o, { link: null });
  assert.equal(resolveKeybindings(o, false).link, null);
  o = assignBinding(o, "link", "mod+o", false);
  assert.deepEqual(o, { link: "mod+o", quickOpen: null });
  o = resetBinding(o, "link", false);
  assert.deepEqual(o, { quickOpen: null });
});

test("settings from a backup or another version are read with care", () => {
  assert.equal(sanitizeKeybindings(undefined), undefined);
  assert.equal(sanitizeKeybindings([]), undefined);
  assert.equal(sanitizeKeybindings("mod+f"), undefined);
  assert.deepEqual(
    sanitizeKeybindings({
      find: "Shift+Mod+J",
      link: null,
      unknown: "mod+u",
      save: "mod+",
      history: 4,
    }),
    { find: "mod+shift+j", link: null },
  );
  // Two changed commands on one key: the first keeps it.
  const r = resolveKeybindings({ find: "mod+j", link: "mod+j" }, false);
  assert.equal(r.find, "mod+j");
  assert.equal(r.link, null);
  // A changed command wins over another's default.
  const d = resolveKeybindings({ history: "mod+k" }, false);
  assert.equal(d.history, "mod+k");
  assert.equal(d.link, null);
});

test("keys the browser, the system or the editor keep are refused", () => {
  const web = { mac: false, desktop: false };
  const macWeb = { mac: true, desktop: false };
  const macDesktop = { mac: true, desktop: true };
  const desktop = { mac: false, desktop: true };
  assert.match(bindingProblem("mod+t", web).message, /browser keeps Ctrl\+T/);
  assert.ok(bindingProblem("mod+t", web).blocking);
  assert.equal(bindingProblem("mod+t", desktop), null);
  assert.match(bindingProblem("mod+w", macWeb).message, /browser keeps ⌘W/);
  assert.equal(bindingProblem("mod+w", macDesktop), null);
  assert.match(bindingProblem("mod+w", desktop).message, /window keeps/);
  assert.match(bindingProblem("mod+q", macDesktop).message, /macOS keeps ⌘Q/);
  assert.match(bindingProblem("mod+h", macDesktop).message, /macOS/);
  assert.equal(bindingProblem("mod+h", desktop), null);
  assert.match(
    bindingProblem("mod+b", web).message,
    /editor uses Ctrl\+B for bold/,
  );
  assert.match(bindingProblem("mod+z", macWeb).message, /undo/);
  assert.match(bindingProblem("mod+y", web).message, /redo/);
  assert.equal(bindingProblem("mod+y", macWeb), null);
  assert.match(bindingProblem("mod+alt+3", web).message, /heading/);
  assert.match(bindingProblem("mod+shift+,", web).message, /custom CSS/);
  // Keys that type or move the caret need ⌘/Ctrl.
  assert.match(bindingProblem("j", web).message, /Add Ctrl/);
  assert.match(bindingProblem("shift+j", macWeb).message, /Add ⌘/);
  assert.ok(bindingProblem("enter", web).blocking);
  assert.ok(bindingProblem("shift+arrowleft", web).blocking);
  assert.ok(bindingProblem("alt+j", web).blocking);
  assert.equal(bindingProblem("alt+arrowright", web), null);
  assert.equal(bindingProblem("f6", web), null);
  assert.equal(bindingProblem("mod+j", web), null);
  assert.equal(bindingProblem("mod+shift+1", web), null);
});

test("moving a file by its row is listed, and its keys stay free", () => {
  for (const m of [true, false]) {
    const row = fixedShortcuts(m).find((f) =>
      f.label.startsWith("Move a file"),
    );
    assert.deepEqual(row.keys, []);
    for (const key of ["alt+arrowup", "alt+arrowdown"])
      assert.equal(bindingProblem(key, { mac: m, desktop: false }), null);
  }
});

test("a restored backup keeps its shortcuts and drops damaged ones", async () => {
  // workspace.ts reads the desktop bridge from `window` when it loads.
  globalThis.window ??= {};
  const { validateWorkspace, initialWorkspace } = await loadTs("workspace.ts");
  const backup = (keybindings) => {
    const w = structuredClone(initialWorkspace(false));
    w.settings.keybindings = keybindings;
    return validateWorkspace(w);
  };
  assert.deepEqual(backup({ find: "mod+j", link: null }).settings.keybindings, {
    find: "mod+j",
    link: null,
  });
  // Damaged shortcuts fall back to the defaults; the writing still restores.
  assert.ok(!("keybindings" in backup("mod+j").settings));
  assert.deepEqual(
    backup({ find: "nonsense+" }).settings.keybindings,
    undefined,
  );
});

test("a command behind a flag that is off takes no keys, and keeps its own for later", () => {
  // Flags have their defaults here, so comments are off.
  assert.ok(!commandOffered("comment"));
  assert.ok(commandOffered("link"));
  // Keys it was given are kept, but a command that is offered comes first.
  const alone = sanitizeKeybindings({ comment: "mod+k" });
  assert.deepEqual(alone, { comment: "mod+k" });
  const r = resolveKeybindings(alone, false);
  assert.equal(r.link, "mod+k");
  assert.equal(r.comment, null);
  // Swapped while it was on; resetting the other while it is off swaps them
  // back, so neither is without keys when it is on again.
  const swapped = { comment: "mod+k", link: "mod+alt+m" };
  assert.deepEqual(resolveKeybindings(swapped, false).comment, "mod+k");
  assert.equal(resetBinding(swapped, "link", false), undefined);
  // Nothing says its keys are taken, so a command that had none to swap
  // must not leave it without.
  const take = (overrides, key) =>
    assignBinding({ link: null, ...overrides }, "link", key, false);
  // Its own default, when that is free…
  assert.deepEqual(take({ comment: "mod+j" }, "mod+j"), { link: "mod+j" });
  // …else the other's, as if that one had been on it before…
  assert.deepEqual(take({}, "mod+alt+m"), {
    comment: "mod+k",
    link: "mod+alt+m",
  });
  // …and otherwise it isn't turned off for good: it comes back once its
  // keys are free.
  const both = take({ find: "mod+k" }, "mod+alt+m");
  assert.deepEqual(both, { find: "mod+k", link: "mod+alt+m" });
  const freed = assignBinding(both, "link", "mod+j", false);
  assert.equal(resolveKeybindings(freed, false).comment, "mod+alt+m");
});
