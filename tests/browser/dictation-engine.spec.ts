// Dictation with the voice that listens on this device: languages are
// downloaded, offered where they are missing, and taken off again, and spoken
// words go through the microphone and the engine's worker into the page. The
// engine and its files are small stand-ins: the real ones are tens of
// megabytes, and no test hears speech.
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { Route } from "@playwright/test";
import { test, expect, type Page } from "./test";
import { dialogClosed, followDialogs, savedWorkspace } from "./helpers";

const FILES = {
  // Large enough beside the languages to see the progress stand still.
  "tinyasr-relaxed.wasm": Buffer.alloc(4000, "r"),
  "tinyasr.wasm": Buffer.alloc(4000, "p"),
  "silero_vad.onnx.gz": gzipSync("vad"),
  "en-uk.gz": gzipSync("English and Ukrainian"),
  "de.gz": gzipSync("German"),
};
type Name = keyof typeof FILES;
const about = (name: Name, languages?: string[]) => ({
  name,
  size: FILES[name].length,
  sum: createHash("sha256").update(FILES[name]).digest("hex"),
  languages,
});
const MANIFEST = {
  version: "1",
  engine: (Object.keys(FILES) as Name[]).slice(0, 3).map((name) => about(name)),
  languages: [about("en-uk.gz", ["en", "uk"]), about("de.gz", ["de"])],
};

/** In place of src/platform/speech/tinyasr.ts. It hears a word more with each
 *  quarter second of sound, the last one wrongly, and says it all right once
 *  it has the end, which takes it a while. */
function fakeEngine(slow: number) {
  const SAID: Record<string, string> = {
    en: "the morning was quiet and nobody asked",
    de: "der Hafen war still",
  };
  const files = new Set<string>();
  return {
    loaded: (language: string) => files.has(language),
    load: (languages: string[]) => languages.forEach((l) => files.add(l)),
    listen(language: string) {
      let heard = 0;
      const words = () =>
        SAID[language].split(" ").slice(0, Math.floor(heard / 4000));
      return {
        push(sound: Float32Array) {
          if (sound.some((value) => Math.abs(value) > 0.01))
            heard += sound.length;
          const open = words();
          if (open.length) open[open.length - 1] += "x";
          return { settled: "", open: open.join(" ") };
        },
        finish() {
          for (const start = Date.now(); Date.now() - start < slow;);
          const said = words().join(" ");
          return { settled: said && `${said}.`, open: "" };
        },
        drop() {},
      };
    },
  };
}

const script = (body: string) => (route: Route) =>
  route.fulfill({ contentType: "text/javascript", body });
const manifest = script(`export default ${JSON.stringify(MANIFEST)}`);

/** Stands in for the files' server: what was asked of it, and how it answers
 *  the next requests for a file. `slow`: how long the engine takes over the
 *  last words, in ms. */
async function serve(page: Page, slow = 400) {
  const asked: string[] = [];
  const answers: Partial<Record<Name, (route: Route) => unknown>> = {};
  await page.route(/\/speech\/manifest\.json/, manifest);
  await page.route(
    /\/speech\/tinyasr\.ts/,
    script(`export const tinyasr = async () => (${fakeEngine})(${slow});`),
  );
  await page.route(/\/speech\/1\//, (route) => {
    const name = new URL(route.request().url()).pathname.slice(10) as Name;
    asked.push(name);
    return (answers[name] ?? ((r) => r.fulfill({ body: FILES[name] })))(route);
  });
  return { asked, answers };
}

/** A microphone that hears a tone. */
const microphoneHears = (page: Page) =>
  page.addInitScript(() => {
    const tracks: MediaStreamTrack[] = [];
    Object.assign(window, { tracks });
    const getUserMedia = async () => {
      // As the app's own: a busy sound card doesn't stop it.
      const context = new AudioContext({ sinkId: { type: "none" } } as object);
      const tone = context.createOscillator();
      const to = context.createMediaStreamDestination();
      tone.connect(to);
      tone.start();
      await context.resume();
      tracks.push(...to.stream.getTracks());
      return to.stream;
    };
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia },
    });
  });
/** The microphones still in use. */
const live = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { tracks: MediaStreamTrack[] }).tracks.filter(
        ({ readyState }) => readyState === "live",
      ).length,
  );

const writing = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });
const microphone = (page: Page) =>
  page.getByRole("button", { name: "Dictate", exact: true });
const panel = (page: Page) => page.getByRole("group", { name: "Dictation" });
const settings = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const row = (page: Page, language: string) =>
  settings(page)
    .getByRole("list", { name: "Languages to switch between" })
    .getByRole("listitem")
    .filter({ hasText: new RegExp(`^\\d${language}`) });
/** A language's row once it is on this device: with its place, the space it
 *  takes, and what it shares that with. */
const READY = {
  English: /^\dEnglish1 MB together with Українська$/,
  Українська: /^\dУкраїнська1 MB together with English$/,
  Deutsch: /^\dDeutsch1 MB$/,
};
const button = (within: ReturnType<Page["locator"]>, name: string) =>
  within.getByRole("button", { name, exact: true });

async function open(page: Page) {
  await page.goto("/");
  await expect(writing(page)).toBeVisible();
  await followDialogs(page);
}
async function openSettings(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await settings(page).getByRole("tab", { name: "Dictation" }).click();
}
async function closeSettings(page: Page) {
  await page.keyboard.press("Escape");
  await dialogClosed(page);
}
/** Turned on, with German added to the usual languages. */
const turnOn = (page: Page) =>
  page.addInitScript(() => {
    localStorage.setItem("faden.dictation.on", "on");
    localStorage["faden.dictation"] ??= JSON.stringify({
      languages: ["en", "de", "uk"],
    });
  });

test("turned on, dictation offers its first language, downloads it when told to, and another tab finds it there", async ({
  page,
  context,
}) => {
  const { asked, answers } = await serve(page);
  await open(page);
  await openSettings(page);
  await settings(page).getByRole("switch", { name: "Use dictation" }).click();
  await expect(settings(page)).toContainText("Download English to start");
  await expect(row(page, "English")).toContainText("Українська comes with it.");
  expect(asked).toEqual([]);

  let go = () => {};
  answers["en-uk.gz"] = (route) =>
    new Promise<void>((done) => {
      go = () =>
        done(route.fulfill({ body: FILES["en-uk.gz"] }).catch(() => {}));
    });
  const download = button(row(page, "English"), "Download English");
  await download.click();
  await expect(row(page, "English")).toContainText(/Downloading 9\d%/);
  await expect(row(page, "Українська")).toContainText(/Downloading 9\d%/);
  await button(row(page, "English"), "Cancel the download of English").click();
  await expect(download).toBeVisible();
  go();
  delete answers["en-uk.gz"];
  await download.click();
  await expect(row(page, "English")).toHaveText(READY.English);
  await expect(row(page, "Українська")).toHaveText(READY.Українська);
  await expect(settings(page)).not.toContainText("Download English to start");
  // The engine's files came once.
  expect(asked.filter((name) => name === "tinyasr.wasm")).toHaveLength(1);

  // Another tab finds it, and asks for nothing. (This one stays open: the
  // private windows WebKit is tested in forget a site's files with its last.)
  asked.length = 0;
  const tab = await context.newPage();
  await tab.route(/\/speech\/manifest\.json/, manifest);
  await open(tab);
  await openSettings(tab);
  await expect(row(tab, "English")).toHaveText(READY.English);
  // Taken off there, it is gone here too.
  // By key: WebKit's mouse sometimes hangs in a second tab.
  await button(settings(tab), "Remove English").press("Enter");
  await expect(row(page, "English")).toHaveCount(0);
  expect(asked).toEqual([]);
});

test("a download that fails says why and is tried again, and a language taken off the list goes unless another needs its file", async ({
  page,
}) => {
  const { asked, answers } = await serve(page);
  await turnOn(page);
  await open(page);
  await openSettings(page);
  const german = row(page, "Deutsch");
  const again = button(german, "Try to download Deutsch again");
  answers["de.gz"] = (route) => route.abort();
  await button(german, "Download Deutsch").click();
  await expect(german).toContainText("Check your connection");
  answers["de.gz"] = (route) => route.fulfill({ status: 503 });
  await again.click();
  await expect(german).toContainText("It can’t be downloaded right now");
  answers["de.gz"] = (route) => route.fulfill({ body: "another file" });
  await again.click();
  await expect(german).toContainText("arrived damaged");
  delete answers["de.gz"];
  await again.click();
  await expect(german).toHaveText(READY.Deutsch);
  await button(row(page, "English"), "Download English").click();
  await expect(row(page, "English")).toHaveText(READY.English);

  await expect(
    settings(page).getByRole("link", { name: "License and source" }),
  ).toHaveAttribute("href", /\/speech#readme$/);

  const kept = () =>
    page.evaluate(async () =>
      (await (await caches.open("faden-speech")).keys()).map(({ url }) => url),
    );
  const has = async (at: number) =>
    (await kept()).some((url) => url.endsWith(MANIFEST.languages[at].sum));
  await button(settings(page), "Remove English").click();
  await expect(row(page, "English")).toHaveCount(0);
  await button(settings(page), "Remove Deutsch").click();
  await expect.poll(() => has(1)).toBe(false);
  // Ukrainian is still wanted.
  expect(await has(0)).toBe(true);
  asked.length = 0;
  await settings(page).getByRole("button", { name: "Add language" }).click();
  await page.getByRole("menuitem", { name: "English" }).click();
  await expect(row(page, "English")).toHaveText(READY.English);
  expect(asked).toEqual([]);
});

test("the last language can be removed too: its file goes and stays gone, and the microphone offers to add one", async ({
  page,
  context,
}) => {
  const { asked } = await serve(page);
  await turnOn(page);
  await open(page);
  await openSettings(page);
  await button(row(page, "English"), "Download English").click();
  await expect(row(page, "English")).toHaveText(READY.English);
  for (const name of ["Deutsch", "English", "Українська"])
    await button(settings(page), `Remove ${name}`).click();
  const none = settings(page).getByText("There are none. Add one to dictate.");
  await expect(none).toBeVisible();
  await expect(
    settings(page).getByRole("button", { name: "Add language" }),
  ).toBeFocused();
  const files = () =>
    page.evaluate(
      async (sums) =>
        (await (await caches.open("faden-speech")).keys()).filter(({ url }) =>
          sums.some((sum) => url.endsWith(sum)),
        ).length,
      MANIFEST.languages.map(({ sum }) => sum),
    );
  await expect.poll(files).toBe(0);
  // Another tab stays open: the private windows WebKit is tested in forget a
  // site's files with its last.
  const tab = await context.newPage();
  await tab.route(/\/speech\/manifest\.json/, manifest);
  await open(tab);
  await page.reload();
  await expect(writing(page)).toBeVisible();
  await followDialogs(page);
  await openSettings(page);
  await expect(none).toBeVisible();
  await expect(settings(page)).not.toContainText("to start");
  expect(await files()).toBe(0);
  await closeSettings(page);

  // The shortcut and the microphone offer to add one, by keyboard too.
  asked.length = 0;
  await writing(page).click();
  await page.keyboard.press("ControlOrMeta+Shift+d");
  const adds = page.getByRole("dialog", { name: "Add a language" });
  await expect(adds).toContainText("There is no language to dictate in.");
  await expect(adds).toBeFocused();
  await page.keyboard.press("Escape");
  // Gone, not only on its way out: it has no name then.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await microphone(page).click();
  await button(adds, "Add language").press("Enter");
  await page.getByRole("menuitem", { name: "Deutsch" }).press("Enter");
  const offer = page.getByRole("dialog", { name: "Download a language" });
  await expect(offer).toContainText("Deutsch is on this device now.");
  await expect(offer).toBeFocused();
  await expect(button(offer, "Dictate")).toBeVisible();
  expect(asked).toEqual(["de.gz"]);
  await page.keyboard.press("Escape");
  await openSettings(page);
  await expect(row(page, "Deutsch")).toHaveText(READY.Deutsch);
});

test("Space used counts what dictation downloaded, and only then names it", async ({
  page,
}) => {
  await serve(page);
  await turnOn(page);
  await open(page);
  await openSettings(page);
  const tab = (name: string) => settings(page).getByRole("tab", { name });
  const space = settings(page).locator('[data-row="Space used"]');
  /** Opens Storage and backup anew, with the details. */
  const look = async () => {
    await tab("Storage and backup").click();
    await button(space, "Show details").click();
    await expect(space).toContainText("Offline app");
  };
  const kept = () => page.evaluate(() => caches.has("faden-speech"));
  const kilobytes = (names: Name[]) =>
    `${+(names.reduce((sum, name) => sum + FILES[name].length, 0) / 1000).toFixed(1)} KB`;
  const engine = MANIFEST.engine.map(({ name }) => name);

  await page.evaluate(() => caches.delete("faden-speech"));
  await look();
  await expect(space).not.toContainText("Dictation");
  // Looking made no cache.
  expect(await kept()).toBe(false);

  await tab("Dictation").click();
  await button(row(page, "Deutsch"), "Download Deutsch").click();
  await expect(row(page, "Deutsch")).toHaveText(READY.Deutsch);
  await look();
  await expect(space).toContainText(
    `Dictation${kilobytes([...engine, "de.gz"])}`,
  );

  await page.evaluate(() => caches.delete("faden-speech"));
  await tab("Dictation").click();
  await look();
  await expect(space).not.toContainText("Dictation");
});

test("the microphone offers a language that isn't there, and the words spoken are put right to the last one", async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === "firefox",
    "without a sound card, Firefox runs no AudioContext",
  );
  const { asked } = await serve(page);
  await microphoneHears(page);
  await turnOn(page);
  await open(page);
  await writing(page).click();
  await microphone(page).click();
  const offer = page.getByRole("dialog", { name: "Download a language" });
  await expect(offer).toContainText("English isn’t on this device yet.");
  expect(asked).toEqual([]);
  expect(await live(page)).toBe(0);
  await button(offer, "Download").click();
  await button(offer, "Dictate").click();

  // Accepted in the middle of a word: what the engine makes of it in the end
  // stands there once, and what is typed meanwhile comes behind it.
  await expect(writing(page)).toHaveText(/^The morning.*x$/);
  await button(panel(page), "Accept").click();
  await page.keyboard.type(" Then");
  await expect(panel(page)).toHaveCount(0);
  expect(await live(page)).toBe(0);
  await expect(writing(page)).toHaveText(
    /^The morning( was( quiet( and( nobody( asked)?)?)?)?)?\. Then$/,
  );
  const text = await writing(page).textContent();

  // Another language, from the panel, without stopping.
  await page.keyboard.press("Enter");
  await microphone(page).click();
  await button(panel(page), "Deutsch").click();
  const inPanel = panel(page).getByRole("group", { name: "Download" });
  await expect(inPanel).toContainText("Deutsch isn’t on this device yet.");
  await expect(microphone(page)).toHaveAttribute("aria-pressed", "true");
  await button(inPanel, "Download").click();
  await button(inPanel, "Go on in Deutsch").click();
  await expect(inPanel).toHaveCount(0);
  await expect(writing(page)).toContainText("er Hafen war");
  // Taken back, everything said since goes, and nothing comes after.
  await button(panel(page), "Decline").click();
  await expect(panel(page)).toHaveCount(0);
  expect(await live(page)).toBe(0);
  await page.waitForTimeout(600);
  await expect(writing(page)).toHaveText(text!);
});

test.describe("a slow engine", () => {
  test.skip(
    ({ browserName }) => browserName === "firefox",
    "without a sound card, Firefox runs no AudioContext",
  );
  /** Everything downloaded, and dictating with words on the screen. */
  async function speak(page: Page, slow: number) {
    await serve(page, slow);
    await microphoneHears(page);
    await turnOn(page);
    await open(page);
    await openSettings(page);
    await button(row(page, "English"), "Download English").click();
    await expect(row(page, "English")).toHaveText(READY.English);
    await closeSettings(page);
    await writing(page).click();
    await microphone(page).click();
    await expect(writing(page)).toHaveText(/^The morning.*x$/);
  }
  const SAID = "[Tt]he( morning)?( was)?( quiet)?( and)?( nobody)?( asked)?";

  test("the last words are waited for, however long they take", async ({
    page,
  }) => {
    await speak(page, 6500);
    await button(panel(page), "Accept").click();
    // Nothing is recorded any more meanwhile.
    await expect.poll(() => live(page)).toBe(0);
    await page.keyboard.type(" Then");
    await expect(panel(page)).toHaveCount(0, { timeout: 15000 });
    await expect(writing(page)).toHaveText(new RegExp(`^${SAID}\\. Then$`));
  });

  test("speaking on at once waits for the accepted words, and declining takes only the new ones", async ({
    page,
  }) => {
    await speak(page, 2000);
    await button(panel(page), "Accept").click();
    await page.keyboard.type(" Then");
    await microphone(page).click();
    await expect(microphone(page)).toHaveAttribute("aria-pressed", "true");
    // The button shows as pressed before the microphone has opened.
    await expect.poll(() => live(page)).toBe(1);
    // The accepted words are put right, then the new ones follow the caret.
    await expect(writing(page)).toHaveText(
      new RegExp(`^${SAID}\\. Then ${SAID}x$`),
    );
    await button(panel(page), "Accept").click();
    await microphone(page).click();
    await button(panel(page), "Decline").click();
    expect(await live(page)).toBe(0);
    await expect(panel(page)).toHaveCount(0);
    await expect(writing(page)).toHaveText(
      new RegExp(`^${SAID}\\. Then ${SAID}\\.$`),
    );
  });

  test("what is typed over the selected words before the new ones come is kept", async ({
    page,
  }) => {
    await speak(page, 2000);
    await button(panel(page), "Accept").click();
    await page.keyboard.type(" old");
    await page.keyboard.press("Shift+ControlOrMeta+ArrowLeft");
    await expect
      .poll(() => page.evaluate(() => getSelection()!.toString().trim()))
      .toBe("old");
    await microphone(page).click();
    await expect(microphone(page)).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.type("new");
    await expect(writing(page)).toHaveText(
      new RegExp(`^${SAID}\\. new ${SAID}x$`),
    );
  });

  test("the new words take the place of selected ones, or go where they are sent before they come", async ({
    page,
  }) => {
    await speak(page, 2000);
    await button(panel(page), "Accept").click();
    await page.keyboard.type(" old");
    await page.keyboard.press("Shift+ControlOrMeta+ArrowLeft");
    await expect
      .poll(() => page.evaluate(() => getSelection()!.toString().trim()))
      .toBe("old");
    await microphone(page).click();
    // Hidden, and only gone once the new ones have settled.
    await expect(writing(page)).toHaveText(
      new RegExp(`^${SAID}\\. old${SAID}x$`),
    );
    await button(panel(page), "Accept").click();

    // Begun behind those, then sent to a line of its own.
    await microphone(page).click();
    await expect(microphone(page)).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Below");
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    const lines = writing(page).locator("p");
    await expect(lines.nth(1)).toHaveText(new RegExp(`^Below ${SAID}x$`));
    await expect(lines.first()).toHaveText(
      new RegExp(`^${SAID}\\. ${SAID}\\.$`),
    );
  });

  test("accepted words take the place of the selected ones, whatever is typed behind them meanwhile", async ({
    page,
  }) => {
    await speak(page, 2000);
    await button(panel(page), "Accept").click();
    await expect(panel(page)).toHaveCount(0);
    await page.keyboard.type(" old");
    await page.keyboard.press("Shift+ControlOrMeta+ArrowLeft");
    await expect
      .poll(() => page.evaluate(() => getSelection()!.toString().trim()))
      .toBe("old");
    await microphone(page).click();
    await expect(writing(page)).toHaveText(
      new RegExp(`^${SAID}\\. old${SAID}x$`),
    );
    await button(panel(page), "Accept").click();
    await page.keyboard.type(" Then");
    await expect(panel(page)).toHaveCount(0);
    // Without a full stop: there is text behind them, and "old" had none.
    await expect(writing(page)).toHaveText(
      new RegExp(`^${SAID}\\. ${SAID} Then$`),
    );
  });

  test("the caret stays behind everything accepted while the words still come", async ({
    page,
  }) => {
    await speak(page, 2000);
    await button(panel(page), "Accept").click();
    await page.keyboard.type(" and");
    await microphone(page).click();
    await expect(microphone(page)).toHaveAttribute("aria-pressed", "true");
    await button(panel(page), "Accept").click();
    await page.keyboard.type(" then");
    await expect(panel(page)).toHaveCount(0, { timeout: 15000 });
    await expect(writing(page)).toHaveText(
      new RegExp(`^${SAID}\\. and( ${SAID}\\.)? then$`),
    );
  });

  test("a file left meanwhile keeps the words as they were on the screen", async ({
    page,
  }) => {
    await speak(page, 2000);
    await button(panel(page), "Accept").click();
    const seen = await writing(page).textContent();
    await page.getByRole("button", { name: "New file", exact: true }).click();
    await page.getByRole("textbox", { name: "File name" }).fill("Second");
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("textbox", { name: "Document title" }),
    ).toHaveValue("Second");
    await expect(panel(page)).toHaveCount(0);
    // Longer than the engine takes.
    await page.waitForTimeout(2500);
    await expect(writing(page)).toHaveText("");
    const kept = async () =>
      (await savedWorkspace(page)).docs.find(
        (doc: { id: string }) => doc.id === "test-untitled",
      ).markdown;
    await expect.poll(kept).toBe(seen);
  });
});
