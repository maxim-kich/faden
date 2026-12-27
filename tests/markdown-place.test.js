import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const { atTextStart, behindMarkers, markdownAround, markdownLanding } =
  await loadTs("core/markdownPlace.ts");
const { joinSpoken } = await loadTs("core/spokenText.ts");

/** The text with ‹words› spoken at its | (or over what stands between two),
 *  as an editor would do it. */
function speak(marked, words) {
  const [head, ...rest] = marked.split("|>");
  const text = head + rest.join("");
  const replaced = rest.length > 1 ? rest[0] : undefined;
  let from = head.length;
  let to = from + (replaced?.length ?? 0);
  const lineAt = (pos) => {
    const start = text.lastIndexOf("\n", pos - 1) + 1;
    const end = text.indexOf("\n", pos);
    return { start, end: end < 0 ? text.length : end };
  };
  const next = (from, to) => text.slice(Math.max(0, from), to);
  const a = lineAt(from);
  if (!replaced)
    from = to = a.start + markdownLanding(next(a.start, a.end), from - a.start);
  const b = lineAt(to);
  const around = markdownAround(
    {
      line: next(a.start, a.end),
      from: from - a.start,
      above: a.start ? next(lineAt(a.start - 1).start, a.start - 1) : "",
    },
    {
      line: next(b.start, b.end),
      to: to - b.start,
      below: b.end < text.length ? next(b.end + 1, lineAt(b.end + 1).end) : "",
    },
  );
  const {
    lead,
    text: said,
    trail,
  } = joinSpoken(words, {
    ...around,
    language: "en",
    replaced,
  });
  return text.slice(0, from) + lead + said + trail + text.slice(to);
}

test("words at the start of a line land behind its marker, with a capital", () => {
  for (const marker of [
    "# ",
    "###### ",
    "- ",
    "* ",
    "12. ",
    "3) ",
    "- [ ] ",
    "- [x] ",
    "> ",
    "> > ",
    "> - ",
    "  - ",
    "- 1. ",
    "| ",
  ]) {
    assert.equal(speak(`|>${marker}`, "the sea"), `${marker}The sea`);
    assert.equal(speak(`${marker}|>`, "the sea"), `${marker}The sea`);
    assert.equal(speak(`|>${marker}old`, "the sea"), `${marker}The sea old`);
  }
  assert.equal(speak("Before\n\n|># ", "the sea"), "Before\n\n# The sea");
});

test("what only looks like a marker is text", () => {
  for (const line of ["#tag", "-5", "1945.", "**bold**", "---", ""])
    assert.equal(markdownLanding(line, 0), 0, line);
});

test("a line that goes on with a paragraph doesn't start a sentence", () => {
  assert.equal(speak("He waited\n|>", "The end"), "He waited\nthe end");
  assert.equal(speak("He left.\n|>", "the end"), "He left.\nThe end");
  assert.equal(speak("He **left.**\n|>", "the end"), "He **left.**\nThe end");
  assert.equal(speak("- He waited\n  |>", "The end"), "- He waited\n  the end");
  assert.equal(speak("> He waited\n> |>", "The end"), "> He waited\n> the end");
  // A new one begins here.
  for (const above of ["", "# Title", "---", "```", "| a | b |"])
    assert.equal(speak(`${above}\n|>`, "the end"), `${above}\nThe end`);
  assert.equal(speak("He waited\n- |>", "the end"), "He waited\n- The end");
  assert.equal(speak("He waited\n> |>", "the end"), "He waited\n> The end");
});

test("bold, italics and code keep their marks", () => {
  assert.equal(speak("**|>**", "the sea"), "**The sea**");
  assert.equal(speak("He saw **|>**", "The sea"), "He saw **the sea**");
  assert.equal(speak("He saw `|>`", "The sea"), "He saw `the sea`");
  assert.equal(speak("**It** |>", "The sea"), "**It** the sea");
  assert.equal(speak("**It**|>", "The sea"), "**It** the sea");
  assert.equal(speak("_It rained._|>", "the sea"), "_It rained._ The sea");
  assert.equal(speak("He |>**saw**", "never"), "He never **saw**");
});

test("words never land in a link's address", () => {
  const link = "See [the sea](https://a.b/c_(d)) now";
  for (const at of ["]", "(", "https", "/c", "(d", "))"]) {
    const offset = link.indexOf(at, 9) + (at === "]" ? 1 : 0);
    assert.equal(link.slice(markdownLanding(link, offset)), " now", at);
  }
  // In its label they do.
  assert.equal(speak("[the|>](https://a.b)", "sea"), "[the sea](https://a.b)");
  assert.equal(speak("![a|>](sea.png)", "boat"), "![a boat](sea.png)");
});

test("words spoken over others stand where those stood", () => {
  assert.equal(speak("a |>red|> door", "Blue."), "a blue door");
  assert.equal(speak("# |>old title|>", "New title."), "# New title.");
  // The paragraph goes on below: no full stop comes in.
  assert.equal(speak("a |>red|>\ndoor", "Blue."), "a blue\ndoor");
  assert.equal(
    speak("It was |>late.|>\n\nNext", "Early."),
    "It was early.\n\nNext",
  );
  assert.equal(speak("a |>red\nold|> door", "Blue."), "a blue door");
});

test("words spoken over a line leave its marker", () => {
  assert.equal(behindMarkers("# Old title", 0), 2);
  assert.equal(behindMarkers("- [ ] task", 4), 6);
  assert.equal(behindMarkers("> - quote", 0), 4);
  assert.equal(behindMarkers("# Old title", 6), 6);
  assert.equal(behindMarkers("#tag", 0), 0);
  assert.equal(behindMarkers("# \r", 0), 2);
});

test("words never land between the two halves of a Windows line end", () => {
  assert.equal(markdownLanding("one\r", 4), 3);
  assert.equal(markdownLanding("# \r", 0), 2);
  assert.equal(speak("He waited\r\n|>", "The end"), "He waited\r\nthe end");
  assert.equal(speak("He waited|>\r\n", "the end"), "He waited the end\r\n");
});

test("a new line has nothing before the voice but its marker", () => {
  assert.equal(atTextStart("", 0), true);
  assert.equal(atTextStart("- ", 2), true);
  assert.equal(atTextStart("- one", 2), true);
  assert.equal(atTextStart("- one", 5), false);
  assert.equal(atTextStart("- \r", 2), true);
});
