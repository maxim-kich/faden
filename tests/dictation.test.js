import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const { joinSpoken, betweenWords } = await loadTs("core/spokenText.ts");
const { afterEdit } = await loadTs("core/openWords.ts");

const join = (before, words, after = "", more = {}) => {
  const { lead, text, trail } = joinSpoken(words, {
    before,
    after,
    language: "en",
    ...more,
  });
  return before + lead + text + trail + after;
};

test("spoken words get the spaces that are missing, and no more", () => {
  assert.equal(join("", "The sea."), "The sea.");
  assert.equal(join("It rained.", "The sea."), "It rained. The sea.");
  assert.equal(join("It rained. ", "The sea."), "It rained. The sea.");
  assert.equal(join("the red", "Door", "opened"), "the red Door opened");
  assert.equal(join("(", "Later", ")"), "(Later)");
  assert.equal(join("It rained", ", and stopped"), "It rained, and stopped");
});

test("a sentence starts with a capital, and an everyday word inside one loses its own", () => {
  assert.equal(join("", "the sea"), "The sea");
  assert.equal(join("“Go.” ", "he said"), "“Go.” He said");
  assert.equal(join("He waited,", "And she left"), "He waited, and she left");
  // Any other word may be a name, or a German noun.
  assert.equal(join("He met", "Mara"), "He met Mara");
  assert.equal(join("Er sah", "Boote", "", { language: "de" }), "Er sah Boote");
  assert.equal(
    join("Він чекав,", "І вона пішла", "", { language: "uk" }),
    "Він чекав, і вона пішла",
  );
});

test("words spoken over others stand where those stood", () => {
  const over = (before, words, after, replaced, language = "en") =>
    join(before, words, after, { replaced, language });
  assert.equal(
    over("a loaf of ", "Bread.", " under", "bred"),
    "a loaf of bread under",
  );
  assert.equal(over("", "bread", " is", "Bred"), "Bread is");
  assert.equal(over("un", "Glad", "ness", "happi"), "ungladness");
  assert.equal(over("and ", "I'm", " here", "we are"), "and I'm here");
  assert.equal(over("ein ", "Segel", " am", "seil", "de"), "ein Segel am");
  assert.equal(over("It was ", "late.", "", "early."), "It was late.");
});

test("words land between words, never inside one", () => {
  assert.equal(betweenWords("the harbour", 3), 3);
  assert.equal(betweenWords("the harbour", 5), 4);
  assert.equal(betweenWords("the harbour", 9), 11);
  assert.equal(betweenWords("", 0), 0);
});

// Open words from 10 to 20.
const edit = (from, to, size, more = {}) => ({
  from,
  to,
  size,
  breaks: false,
  ...more,
});
const after = (change, listening = false) =>
  afterEdit({ from: 10, to: 20 }, change, listening);

test("open words follow the text, and a correction in them is one of them", () => {
  assert.deepEqual(after(edit(2, 2, 5)), {
    words: { from: 15, to: 25 },
    outside: true,
  });
  assert.deepEqual(after(edit(30, 35, 0)), {
    words: { from: 10, to: 20 },
    outside: true,
  });
  assert.deepEqual(after(edit(12, 14, 3)), {
    words: { from: 10, to: 21 },
    outside: false,
  });
  // A letter at either edge belongs to the word it touches.
  assert.deepEqual(after(edit(20, 20, 1)).words, { from: 10, to: 21 });
  assert.deepEqual(after(edit(10, 10, 1)).words, { from: 10, to: 21 });
});

test("a space at their end is the writer going on, unless the voice is on", () => {
  const space = edit(20, 20, 1, { breaks: true });
  assert.deepEqual(after(space), {
    words: { from: 10, to: 20 },
    outside: true,
  });
  assert.deepEqual(after(space, true), {
    words: { from: 10, to: 21 },
    outside: false,
  });
  assert.deepEqual(after(edit(10, 10, 4, { breaks: true }), true).words, {
    from: 14,
    to: 24,
  });
});

test("open words end when they are deleted or undone", () => {
  assert.equal(after(edit(10, 20, 0)).words, null);
  // The undo also brought back what they had replaced.
  assert.equal(after(edit(10, 20, 4, { history: true })).words, null);
  assert.equal(after(edit(5, 25, 1)).words, null);
  // Written over by hand, they are still what was said, put right.
  assert.deepEqual(after(edit(10, 20, 4)).words, { from: 10, to: 14 });
  // Part of them gone together with the text beside them.
  assert.deepEqual(after(edit(5, 12, 1)).words, { from: 6, to: 14 });
  assert.deepEqual(after(edit(18, 25, 2)).words, { from: 10, to: 18 });
});

test("the choices on this device fall back one by one, and a refused save still counts", async () => {
  const S = await loadTs("platform/dictationSettings.ts");
  const usual = {
    languages: ["en", "uk"],
    start: "both",
    key: S.VOICE_KEYS[0].code,
    place: "bar",
  };
  assert.deepEqual(S.readDictationSettings(null), usual);
  assert.deepEqual(
    S.readDictationSettings({
      language: "tlh",
      languages: ["uk", "tlh", "uk"],
      start: "hold",
      key: "KeyA",
      place: "line",
    }),
    {
      ...usual,
      languages: ["uk"],
      start: "hold",
      place: "line",
    },
  );
  assert.equal(S.readDictationSettings({ key: "none" }).key, "none");
  // A list the writer has stays as it is.
  const before = { ...usual, languages: ["en", "de", "uk"] };
  assert.deepEqual(S.readDictationSettings(before), before);
  const listed = (stored) => S.readDictationSettings(stored).languages;
  // So does an empty one; one with nothing known in it isn't a choice.
  assert.deepEqual(listed({ languages: [] }), []);
  assert.deepEqual(listed({ languages: [], language: "en" }), []);
  assert.deepEqual(listed({ languages: ["tlh"] }), ["en", "uk"]);
  assert.deepEqual(listed({ languages: "en" }), ["en", "uk"]);
  // The default was once apart from the order: it comes first.
  const three = ["en", "de", "uk"];
  assert.deepEqual(listed({ language: "uk", languages: three }), [
    "uk",
    "en",
    "de",
  ]);
  assert.deepEqual(listed({ language: "fr", languages: three }), three);
  assert.deepEqual(listed({ language: "uk" }), ["uk", "en"]);
  let refuse = false;
  const kept = {};
  globalThis.localStorage = {
    getItem: (key) => kept[key] ?? null,
    setItem(key, value) {
      if (refuse) throw new Error("full");
      kept[key] = value;
    },
  };
  // The first is stored as `language` too, where older versions look for it.
  const stored = () => JSON.parse(kept[S.DICTATION_KEY]);
  S.changeDictationSettings({ languages: ["uk", "en", "fr"] });
  assert.equal(stored().language, "uk");
  assert.deepEqual(stored().languages, ["uk", "en", "fr"]);
  assert.equal(S.dictationSettingsUnsaved(), false);
  S.changeDictationSettings({ languages: ["fr", "uk", "en"] });
  assert.equal(stored().language, "fr");
  assert.deepEqual(S.dictationSettings().languages, ["fr", "uk", "en"]);
  // All taken off, and one added again.
  S.changeDictationSettings({ languages: [] });
  assert.deepEqual(S.dictationSettings().languages, []);
  assert.deepEqual(S.readDictationSettings(stored()).languages, []);
  S.changeDictationSettings({ languages: ["fr"] });
  assert.equal(stored().language, "fr");
  refuse = true;
  S.changeDictationSettings({ start: "tap" });
  assert.equal(S.dictationSettings().start, "tap");
  assert.equal(S.dictationSettingsUnsaved(), true);
});

test("dictation is off until it is turned on, and a refused save still counts", async () => {
  const S = await loadTs("platform/dictationSwitch.ts");
  const kept = {};
  let refuse = false;
  globalThis.localStorage = {
    getItem: (key) => kept[key] ?? null,
    setItem(key, value) {
      if (refuse) throw new Error("full");
      kept[key] = value;
    },
  };
  assert.equal(S.dictationOn(), false);
  S.setDictationOn(true);
  assert.equal(kept[S.DICTATION_ON_KEY], "on");
  assert.equal(S.dictationOn(), true);
  refuse = true;
  S.setDictationOn(false);
  assert.equal(S.dictationOn(), false);
  assert.equal(S.dictationOnUnsaved(), true);
});
