// Two texts put together (src/sync/merge.ts), as a writer meets it.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
const { mergeTexts, openChoices, choose } = await loadTs("sync/merge.ts");

const text = (...paragraphs) => paragraphs.join("\n\n") + "\n";
const [ONE, TWO, THREE, FOUR] = [
  "Anna opened the old door.",
  "It rained for three days.",
  "The dog slept by the fire.",
  "Nobody knew the way home.",
];
const BASE = text(ONE, TWO, THREE, FOUR);
const merge = (common, here, there, more = {}) =>
  mergeTexts({
    common,
    here,
    there,
    later: "here",
    isKept: () => true,
    ...more,
  });
/** Merged without anything to choose. */
const clean = (common, here, there, more) => {
  const { markdown, choices } = merge(common, here, there, more);
  assert.deepEqual(choices, []);
  return markdown;
};

test("changes in different paragraphs are both on the page, also next to each other", () => {
  assert.equal(
    clean(
      BASE,
      text("Anna shut it.", TWO, THREE, FOUR),
      text(ONE, "It snowed.", THREE, FOUR),
    ),
    text("Anna shut it.", "It snowed.", THREE, FOUR),
  );
  // The same change on both is no choice.
  const both = text(ONE, "It snowed.", THREE, FOUR);
  assert.equal(clean(BASE, both, both), both);
});

test("the same paragraph changed on both is a choice, the later one stands meanwhile", () => {
  const here = text(ONE, "It rained for a week.", THREE, FOUR);
  const there = text(ONE, "It snowed for three days.", THREE, "Home was far.");
  for (const later of ["here", "there"]) {
    const { markdown, choices } = merge(BASE, here, there, { later });
    const both = ["It rained for a week.", "It snowed for three days."];
    const [stands, other] = later === "here" ? both : both.toReversed();
    assert.equal(markdown, text(ONE, stands, THREE, "Home was far."));
    assert.deepEqual(choices, [{ common: TWO, stands, other }]);
  }
});

test("a choice is answered in the text, or gone once the passage was edited", () => {
  const week = "It rained for a week.";
  const snow = "It snowed for three days.";
  const { markdown, choices } = merge(
    BASE,
    text(ONE, week, THREE, FOUR),
    text(ONE, snow, THREE, FOUR),
  );
  const [choice] = choices;
  assert.deepEqual(openChoices(markdown, choices), choices);
  const answers = {
    this: text(ONE, week, THREE, FOUR),
    other: text(ONE, snow, THREE, FOUR),
    both: text(ONE, week, snow, THREE, FOUR),
  };
  for (const [answer, wanted] of Object.entries(answers)) {
    const done = choose(markdown, choices, choice, answer);
    assert.deepEqual(done, { markdown: wanted, choices: [] });
    // Answered again, also if it wasn't noted that it had been.
    assert.deepEqual(choose(wanted, [], choice, "both").markdown, wanted);
    if (answer !== "this")
      assert.equal(choose(wanted, choices, choice, "both").markdown, wanted);
  }
  // Writing elsewhere leaves it open.
  const elsewhere = markdown.replace("Anna", "Eva");
  assert.deepEqual(openChoices(elsewhere, choices), choices);
  const edited = markdown.replace("a week", "a month");
  assert.deepEqual(openChoices(edited, choices), []);
  assert.equal(choose(edited, choices, choice, "other").markdown, edited);
});

test("new paragraphs at the same place are both there, the same one once", () => {
  const both = "The two of them had pasted this.";
  const here = text(ONE, "From here.", both, TWO, THREE, FOUR);
  const there = text(ONE, both, "From there.", TWO, THREE, FOUR);
  assert.equal(
    clean(BASE, here, there),
    text(ONE, both, "From there.", "From here.", TWO, THREE, FOUR),
  );
  // At the end, as when both go on writing.
  assert.equal(
    clean(BASE, BASE + "\nFrom here.\n", BASE + "\nFrom there.\n"),
    text(ONE, TWO, THREE, FOUR, "From there.", "From here."),
  );
});

test("a short answer written on both devices is there twice, unless all is the same", () => {
  const [stay, eat] = [
    ["Will you stay?", "No.", "She left.", "⁂"],
    ["Hungry?", "No.", "He ate alone.", "⁂"],
  ];
  assert.equal(
    clean(BASE, BASE + "\n" + text(...stay), BASE + "\n" + text(...eat)),
    BASE + "\n" + text(...eat, ...stay),
  );
  // Also at different places.
  assert.equal(
    clean(BASE, text("No.", ONE, TWO, THREE, FOUR), BASE + "\nNo.\n"),
    text("No.", ONE, TWO, THREE, FOUR, "No."),
  );
  const same = BASE + "\n" + text(...stay);
  assert.equal(clean(BASE, same, same), same);
  // The same passage pasted on both, and one wrote on in it.
  for (const long of [
    "He asked her once more that evening.",
    "他那天晚上又问了她一次。",
  ]) {
    const pasted = same + "\n" + text(long, "No.");
    const more = pasted.replace("She left.", "She left.\n\nNo.") + "\nYes.\n";
    assert.equal(clean(BASE, pasted, more), more);
    assert.equal(clean(BASE, more, pasted), more);
  }
});

test("a paragraph deleted on one device goes, unless the other one changed it", () => {
  const here = text(ONE, THREE, FOUR);
  const there = text(ONE, TWO, THREE, "Lost.");
  assert.equal(clean(BASE, here, there), text(ONE, THREE, "Lost."));
  assert.equal(
    clean(BASE, here, text(ONE, "It snowed.", THREE, FOUR)),
    text(ONE, "It snowed.", THREE, FOUR),
  );
});

test("it is told whether all of both is still on the page", () => {
  const hasAll = (here, there, common = BASE) =>
    merge(common, here, there).hasAll;
  const more = BASE + "\nMore.\n";
  assert.ok(hasAll(text("New.", ONE, TWO, THREE, FOUR), more));
  // Writing on in a paragraph takes nothing away, other words do.
  const [LONG, REST] = ["The rain had not stopped for days", text(TWO, FOUR)];
  const long = (words) => `${words}\n\n${REST}`;
  const [base, there] = [long(LONG), long(LONG) + "\nMore.\n"];
  assert.ok(hasAll(long(`${LONG}, and Anna waited.`), there, base));
  assert.ok(hasAll(long(LONG.replace("had", "still had")), there, base));
  assert.ok(!hasAll(long(LONG.replace("days", "weeks")), there, base));
  assert.ok(!hasAll(text(ONE, THREE, FOUR), more));
  // Moved here, and something else in its place there.
  const moved = merge(
    BASE,
    text(TWO, THREE, FOUR, ONE),
    text("Snow.", TWO, THREE, FOUR),
  );
  assert.ok(!moved.hasAll && !moved.markdown.includes(ONE));
  // A scene break counts as well, and so does what is to be chosen.
  const wave = text(ONE, "🌊", "***", TWO, THREE);
  assert.ok(!hasAll(text(ONE, "🌊", TWO, THREE), wave + "\nMore.\n", wave));
  assert.ok(
    !hasAll(
      text(ONE, "It snowed.", THREE, FOUR),
      text(ONE, "Sun.", THREE, FOUR),
    ),
  );
});

test("a paragraph moved on one device and changed on the other is there once, at its new place", () => {
  const moved = text(TWO, THREE, FOUR, ONE);
  const changed = text("Anna shut the old door.", TWO, THREE, FOUR);
  const wanted = text(TWO, THREE, FOUR, "Anna shut the old door.");
  assert.equal(clean(BASE, moved, changed), wanted);
  assert.equal(clean(BASE, changed, moved), wanted);
  // Next to a reworded one, it keeps its place.
  const both = text("Anna shut the old door.", FOUR, TWO, THREE);
  assert.equal(clean(BASE, both, BASE + "\nMore.\n"), both + "\nMore.\n");
  // Moved on both: where it was moved last.
  const elsewhere = text(TWO, ONE, THREE, FOUR);
  assert.equal(clean(BASE, moved, elsewhere), moved);
  assert.equal(clean(BASE, moved, elsewhere, { later: "there" }), elsewhere);
});

test("two paragraphs reworded here and one of them there: only that one is a choice", () => {
  const here = text(
    "Anna shut the old door.",
    "It rained for four days.",
    THREE,
    FOUR,
  );
  const there = text(ONE, "It snowed for three days.", THREE, FOUR);
  const { markdown, choices } = merge(BASE, here, there);
  assert.equal(markdown, here);
  assert.deepEqual(
    choices.map((x) => x.common),
    [TWO],
  );
});

test("a paragraph split here and changed there is one passage to choose", () => {
  const { choices } = merge(
    BASE,
    text(ONE, "It rained.", "For three days.", THREE, FOUR),
    text(ONE, "It snowed for three days.", THREE, FOUR),
  );
  assert.deepEqual(choices, [
    {
      common: TWO,
      stands: "It rained.\n\nFor three days.",
      other: "It snowed for three days.",
    },
  ]);
});

test("items of a list are put together one by one, whatever their numbers", () => {
  const list = (...items) =>
    `To do:\n\n${items.map((x, i) => `${i + 1}. ${x}`).join("\n")}\n\nThat is all.\n`;
  const merged = clean(
    list("Bread", "Milk", "Salt"),
    list("Eggs", "Bread", "Milk", "Salt"),
    list("Bread", "Milk", "Black pepper"),
  );
  assert.deepEqual(
    merged.match(/^\d+\. .*$/gm).map((x) => x.slice(3)),
    ["Eggs", "Bread", "Milk", "Black pepper"],
  );
  assert.ok(!/\d\. .*\n\n\d/.test(merged));
});

test("a numbered list starts with the number it had", () => {
  const start = (markdown) => Number(/^\d+/m.exec(markdown)[0]);
  const base = "1. Bread\n2. Milk\n3. Salt\n";
  const pepper = base.replace("Salt", "Pepper");
  const without = "1. Milk\n2. Salt\n";
  for (const later of ["here", "there"])
    assert.equal(start(clean(base, without, pepper, { later })), 1);
  const five = base.replace("1.", "5.");
  assert.equal(start(clean(five, "5. Milk\n6. Salt\n", five + "8. Eggs\n")), 5);
  // Also when the first item is a choice, and after the answer.
  const { markdown, choices } = merge(
    base,
    "1. Black bread\n2. Milk\n3. Salt\n",
    "1. Eggs\n2. White bread\n3. Milk\n4. Salt\n",
  );
  assert.equal(start(markdown), 1);
  const answered = choose(markdown, choices, choices[0], "other").markdown;
  assert.match(answered, /^1\. /);
  assert.match(answered, /White bread/);
});

test("a list whose items have paragraphs between them goes on counting", () => {
  const steps = (...names) =>
    names.flatMap((x, i) => [`${i + 1}. ${x}`, `More on: ${x}`]);
  const [boil, salt, pasta] = ["Boil it.", "Add the salt.", "Add the pasta."];
  const base = text(...steps(boil, salt, pasta), "Enjoy your meal.");
  const peel = steps(boil, "Peel the garlic.", salt, pasta);
  const here = text(...peel, "Enjoy your meal.");
  for (const later of ["here", "there"]) {
    const dinner = base.replace("your meal", "your dinner");
    const wanted = here.replace("your meal", "your dinner");
    assert.equal(clean(base, here, dinner, { later }), wanted);
    assert.equal(clean(base, dinner, here, { later }), wanted);
    // Another step from the other device: nobody had a 5.
    const last = text(
      ...steps(boil, salt, pasta, "Taste it."),
      "Enjoy your meal.",
    );
    assert.equal(
      clean(base, here, last, { later }),
      text(
        ...steps(boil, "Peel the garlic.", salt, pasta, "Taste it."),
        "Enjoy your meal.",
      ),
    );
  }
});

test("an item with something nested in it is the same one with a wider number", () => {
  const list = (names, first = 1) =>
    names
      .map((x, i) => {
        const mark = `${i + first}. `;
        return `${mark}${x}\n${" ".repeat(mark.length)}- More on ${x}\n`;
      })
      .join("");
  const names = Array.from({ length: 9 }, (_, i) => `Item ${i}`);
  const base = list(names);
  const here = list(["New", ...names.with(8, "Item 8 from here")]);
  const there = list(names.with(8, "Item 8 from there"));
  for (const later of ["here", "there"]) {
    const { markdown, choices } = merge(base, here, there, { later });
    assert.equal(choices.length, 1);
    assert.deepEqual(openChoices(markdown, choices), choices);
    const other = choose(markdown, choices, choices[0], "other").markdown;
    const wanted = later === "here" ? "there" : "here";
    assert.equal(
      other,
      list(["New", ...names.with(8, `Item 8 from ${wanted}`)]),
    );
  }
  // A link in it followed a renamed file.
  const link = (to) => base.replace("Item 8", `[Item 8](${to})`);
  assert.equal(
    clean(
      link("A.md"),
      "1. New\n" + link("A.md").replace("[Item", "The [Item"),
      link("B.md"),
    ).match(/The .*/)[0],
    "The [Item 8](B.md)",
  );
});

test("a list counts as the device says that changed it", () => {
  const base = "1. Bread\n2. Milk\n3. Salt\n\nThe end.\n";
  const end = base.replace("The end", "That is all");
  for (const mine of [
    "5. Bread\n6. Milk\n7. Salt\n\nThe end.\n",
    "1. Brown bread\n2. Cold milk\n\nThen the market.\n\n3. Salt\n\nThe end.\n",
    "1. Bread\n2. Milk\n\nThen the market.\n\n1. Salt\n\nThe end.\n",
  ])
    for (const later of ["here", "there"])
      assert.equal(
        clean(base, mine, end, { later }),
        mine.replace("The end", "That is all"),
      );
  // Both: as the later one says.
  const [five, seven] = [5, 7].map((n) => base.replace("1.", `${n}.`));
  assert.match(clean(base, five, seven), /^5\. /);
  assert.match(clean(base, five, seven, { later: "there" }), /^7\. /);
  // Ten is wider than nine: what is in the item stays in it.
  const nine = Array.from({ length: 9 }, (_, i) => `${i + 1}. Item ${i}`);
  const inner = nine.join("\n") + "\n   - Inside\n\nThe end.\n";
  assert.match(
    clean(
      inner,
      "1. New\n" +
        inner.replace(/^\d+/gm, (n) => +n + 1).replace("   -", "    -"),
      inner.replace("The end", "That is all"),
    ),
    /\n10\. Item 8\n {4}- Inside\n\nThat is all/,
  );
  assert.match(
    clean(inner, "1. New\n" + inner, inner.replace("The end", "That is all")),
    /\n10\. Item 8\n {4}- Inside\n\nThat is all/,
  );
});

test("code and tables are never cut", () => {
  const code = "```\nlet a;\n\nlet b;\n```";
  const table = "| a | b |\n| - | - |\n| 1 | 2 |";
  const base = text(ONE, code, table, TWO, THREE);
  const { markdown, choices } = merge(
    base,
    base.replace("let a", "let c").replace("| 1", "| 3"),
    base.replace("let b", "let d"),
  );
  assert.deepEqual(choices, [
    {
      common: code,
      stands: code.replace("let a", "let c"),
      other: code.replace("let b", "let d"),
    },
  ]);
  assert.ok(markdown.includes("| 3 | 2 |"));
});

test("a link that followed a renamed file isn't lost, nor something to choose", () => {
  const base = text(ONE, "See [the map](Map.md) of the town.", THREE);
  const linked = base.replace("Map.md", "Old%20map.md");
  const worded = base.replace("of the town", "of the city");
  const wanted = linked.replace("of the town", "of the city");
  for (const later of ["here", "there"]) {
    assert.equal(clean(base, linked, worded, { later }), wanted);
    assert.equal(clean(base, worded, linked, { later }), wanted);
    // Also if hardly a word is left.
    const anew = text(ONE, "Nobody ever drew one.", THREE);
    assert.equal(clean(base, linked, anew, { later }), anew);
  }
});

test("of two links to one file, the one changed by hand stays so", () => {
  const link = (to) => `[here](${to})`;
  const base = text(ONE, `Look ${link("Map.md")} or ${link("Map.md")}.`, THREE);
  for (const [a, b] of [
    ["Other.md", "Map.md"],
    ["Map.md", "Other.md"],
  ]) {
    const linked = text(ONE, `Look ${link(a)} or ${link(b)}.`, THREE);
    const worded = base.replace("Look", "Look closely");
    assert.equal(
      clean(base, linked, worded),
      linked.replace("Look", "Look closely"),
    );
    // Only a link in it changed: that doesn't bring a deleted one back.
    assert.equal(clean(base, text(ONE, THREE), linked), text(ONE, THREE));
  }
});

test("scene breaks and line ends inside a paragraph stay as they are", () => {
  const base = text(ONE, "***", "A line\\\nand another.", "***", FOUR);
  assert.equal(
    clean(base, base.replace("Anna", "Eva"), base + "\n***\n\nMore.\n"),
    base.replace("Anna", "Eva") + "\n***\n\nMore.\n",
  );
});

test("the later text stands whole if it can't be told what belongs together", () => {
  const here = text("Eva opened the old door.", TWO, THREE, FOUR);
  const there = text(ONE, TWO, THREE, "Nobody cared.");
  assert.ok(merge(BASE, here, there));
  // Nothing in common, or an empty file both wrote in.
  assert.equal(merge("", here, there), undefined);
  // More than half of it is to choose.
  const all = (word) => BASE.replace(/^\w+/gm, word);
  assert.equal(merge(BASE, all("Here"), all("There")), undefined);
  // What only the Markdown view keeps, also if one of them deleted it.
  const html = BASE + "\nHello <b>world</b>.\n";
  assert.equal(merge(html, here, html.replace("cared", "knew")), undefined);
  // Windows line ends.
  const [a, b, c] = [BASE, here, there].map((x) => x.replaceAll("\n", "\r\n"));
  assert.equal(merge(a, b, c), undefined);
  assert.equal(merge(BASE, here, c), undefined);
  const note = "\nA note.[^1]\n\n[^1]: Here.\n";
  assert.equal(merge(BASE + note, here + note, there + note), undefined);
  // The visual editor would write it in another way.
  const asked = [];
  const isKept = (markdown) => (asked.push(markdown), false);
  assert.equal(merge(BASE, here, there, { isKept }), undefined);
  const fails = () => assert.fail("The editor can't read it.");
  assert.equal(merge(BASE, here, there, { isKept: fails }), undefined);
  assert.deepEqual(asked, [
    text("Eva opened the old door.", TWO, THREE, "Nobody cared."),
  ]);
});

test("a paragraph deleted next to a reworded one is told apart from it", () => {
  const { markdown, choices } = merge(
    BASE,
    text(ONE, "The dog slept by the stove.", FOUR),
    text(ONE, TWO, "The cat slept by the fire.", FOUR),
  );
  assert.equal(markdown, text(ONE, "The dog slept by the stove.", FOUR));
  assert.deepEqual(
    choices.map((x) => x.common),
    [THREE],
  );
});

test("the same two texts merged again after a stop give the same", () => {
  const there = text(
    ONE,
    "It rained for four days.",
    THREE,
    "This one is new over there.",
    FOUR,
  );
  const here = text("Eva opened the old door.", TWO, "New here.", THREE);
  const once = clean(BASE, here, there);
  assert.equal(
    once,
    text(
      "Eva opened the old door.",
      "It rained for four days.",
      "New here.",
      THREE,
      "This one is new over there.",
    ),
  );
  assert.equal(clean(BASE, once, there), once);
});

test("a text too long for a phone isn't merged", () => {
  const long = (word, n = 20000) =>
    text(
      ...Array.from({ length: n }, (_, i) => (i ? `Line ${i}` : word)),
      "End",
    );
  assert.equal(
    merge(long("A"), long("B"), long("A").replace("End", "C")),
    undefined,
  );
  const some = (word) => long(word, 5000);
  assert.ok(merge(some("A"), some("B"), some("A").replace("End", "C")));
  // Nor one that was written anew.
  const anew = some("A").replaceAll("Line", "Other");
  assert.equal(merge(some("A"), anew, some("B")), undefined);
});

/** Random numbers that are the same each time. */
function randomFrom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const RUNS = Number(process.env.RUNS ?? 3000);
test("in random texts nothing new is missing, nothing is made up, and merging again loses nothing", () => {
  let merged = 0;
  for (let run = 0; run < RUNS; run++) {
    const random = randomFrom(run);
    const at = (list) => Math.floor(random() * list.length);
    let n = 0;
    const words = () => `One${++n} two${n} three${n} four${n}.`;
    const common = Array.from({ length: 3 + Math.floor(random() * 8) }, () =>
      random() < 0.15 ? "***" : words(),
    );
    const change = () => {
      const list = [...common];
      for (let i = Math.floor(random() * 4); i >= 0; i--) {
        const r = random();
        if (r < 0.4 && list.length) {
          const place = at(list);
          list[place] = `${list[place].replace("***", "Break.")} And ${++n}.`;
        } else if (r < 0.6) list.splice(at([...list, 0]), 0, words());
        else if (r < 0.65) list.splice(at([...list, 0]), 0, "No.");
        else if (r < 0.75) list.splice(at([...list, 0]), 0, "***");
        else if (r < 0.87) list.splice(at(list), 1);
        else {
          const [moving] = list.splice(at(list), 1);
          if (moving) list.splice(at([...list, 0]), 0, moving);
        }
      }
      return list;
    };
    const [here, there] = [change(), change()];
    const later = random() < 0.5 ? "here" : "there";
    const [a, b, c] = [common, here, there].map((x) => text(...x));
    const result = merge(a, b, c, { later });
    if (!result) continue;
    merged++;
    const say = `run ${run}\n${a}--\n${b}--\n${c}--\n${result.markdown}`;
    const page = result.markdown.trimEnd().split("\n\n");
    const kept = [
      ...page,
      ...result.choices.flatMap((x) => x.other.split("\n\n")),
    ];
    for (const x of new Set([...here, ...there]))
      if (!common.includes(x))
        assert.ok(kept.includes(x), `${x} is gone: ${say}`);
    const answers = (list) => list.filter((x) => x.startsWith("No.")).length;
    const most = Math.max(answers(here), answers(there));
    assert.ok(answers(kept) >= most, `An answer is gone: ${say}`);
    for (const x of common)
      if (x !== "***" && here.includes(x) && there.includes(x))
        assert.ok(page.includes(x), `${x} isn't on the page: ${say}`);
    for (const x of page) {
      assert.ok(here.includes(x) || there.includes(x), `${x} is new: ${say}`);
      if (x !== "***" && !x.startsWith("No."))
        assert.equal(
          page.filter((y) => y === x).length,
          1,
          `${x} is there twice: ${say}`,
        );
    }
    // If only one of them changed something, it is that one's text.
    for (const [x, y] of [
      [a, b],
      [b, a],
      [a, c],
      [c, a],
    ]) {
      const alone = merge(a, x, y, { later });
      const wanted = x === a ? y : x;
      if (alone) assert.equal(alone.markdown.trimEnd(), wanted.trimEnd());
    }
    // The other way round it says the same.
    const other = merge(a, c, b, {
      later: later === "here" ? "there" : "here",
    });
    const sorted = (x) => x.markdown.trimEnd().split("\n\n").sort();
    assert.deepEqual(sorted(other), sorted(result), say);
    // Merged once more, as after a stop: all of it is still there.
    const again = merge(a, result.markdown, c, { later });
    if (again) {
      const all = [again.markdown, ...again.choices.map((x) => x.other)].join();
      for (const x of page.filter((y) => !common.includes(y) && y !== "***"))
        assert.ok(all.includes(x), `${x} is gone, again: ${say}`);
    }
  }
  assert.ok(merged > RUNS / 2, `${merged} merged`);
});

test("in random numbered lists with text between them, the numbers of one device stay", () => {
  let merged = 0;
  for (let run = 0; run < RUNS; run++) {
    const random = randomFrom(run);
    const below = (n) => Math.floor(random() * n);
    let n = 0;
    // An item, one that starts at a number, or a paragraph.
    const line = () => ({
      words: `One${++n} two${n} three${n} four${n} five${n} six${n}.`,
      isItem: random() < 0.6,
      start: random() < 0.15 ? 1 + below(9) : undefined,
    });
    // As the editor writes it.
    const write = (lines) => {
      let count = 0;
      return lines
        .map(({ words, isItem, start }, i) => {
          if (!isItem) return `${words}\n\n`;
          const isInside = lines[i - 1]?.isItem;
          count = (!isInside && start) || count + 1;
          return `${count}. ${words}${lines[i + 1]?.isItem ? "\n" : "\n\n"}`;
        })
        .join("")
        .replace(/\n+$/, "\n");
    };
    const base = Array.from({ length: 4 + below(8) }, line);
    const change = () => {
      const lines = [...base];
      for (let i = below(4); i >= 0; i--) {
        const [place, r] = [below(lines.length), random()];
        if (r < 0.3) lines.splice(place, 0, line());
        else if (r < 0.5) lines.splice(place, 1);
        else if (r < 0.7)
          lines[place] = { ...lines[place], start: 1 + below(9) };
        else if (r < 0.85)
          lines[place] = {
            ...lines[place],
            words: `${lines[place].words} More.`,
          };
        else lines.splice(below(lines.length), 0, ...lines.splice(place, 1));
      }
      return lines;
    };
    const [common, one, two] = [base, change(), change()].map(write);
    const later = random() < 0.5 ? "here" : "there";
    for (const [here, there] of [
      [one, common],
      [common, one],
    ]) {
      const alone = merge(common, here, there, { later });
      if (alone) assert.equal(alone.markdown, one, `run ${run}\n${common}`);
    }
    // Of both: each list goes on by one from item to item.
    const both = merge(common, one, two, { later });
    if (!both) continue;
    merged++;
    const lines = both.markdown.split("\n");
    lines.forEach((x, i) => {
      const [was, is] = [lines[i - 1], x].map((y) => /^\d+/.exec(y ?? "")?.[0]);
      if (was && is)
        assert.equal(+is, +was + 1, `run ${run}\n${both.markdown}`);
    });
  }
  assert.ok(merged > RUNS / 2, `${merged} merged`);
});
