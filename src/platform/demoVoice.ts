// Voices without a microphone, for previews and tests. Loaded only with the
// dictation flag on and `?voice=demo` or `?voice=test` in the address.
import { SPOKEN_LANGUAGES } from "../core/spokenText";
import type { LanguageState, Listening, Voice, VoiceEvents } from "./voice";

// What the demo says. [heard|settled]: heard one way first and then put
// right, as recognition does. Each language leaves one wrong word in, for
// trying a correction: "bred", "Seil", "хвіля".
const SCRIPT: Record<string, string[]> = {
  en: [
    "The [mourning|morning] after the storm the harbour was quiet.",
    "Mara walked down to the jetty with a loaf of bred under her arm,",
    "and for the first time in weeks nobody asked her where she was going.",
    "She sat on the [cold|old] wall and waited for the light to turn.",
  ],
  de: [
    "Am Morgen nach dem Sturm war der Hafen still.",
    "Mara ging hinunter zum Steg und sah ein weißes Seil am Horizont,",
    "und zum ersten Mal seit Wochen [fragt|fragte] niemand, wohin sie wollte.",
  ],
  uk: [
    "Уранці після [шторм|шторму] в гавані було тихо.",
    "Мара спустилася до причалу, і лише одна хвіля торкнулася човна,",
    "і вперше за багато тижнів ніхто не [спитає|спитав], куди вона йде.",
  ],
};
/** Said when the wrong word is selected and dictated again. */
const AGAIN: Record<string, string> = {
  bred: "bread",
  Seil: "Segel",
  хвіля: "хвиля",
};

const READY: LanguageState = { state: "ready", size: 33e6 };

/** Where each language's script goes on: the phrase, and the word in it. */
const places: Record<string, { phrase: number; word: number }> = {};

export const demoVoice: Voice = {
  language: () => READY,
  files: () => SPOKEN_LANGUAGES.map(({ code }) => [code]),
  together: () => [],
  subscribe: () => () => {},
  download() {},
  cancel() {},
  remove() {},
  listen(first, events, replaced) {
    let language = first;
    let again: string | undefined = AGAIN[replaced];
    /** The first word not settled yet, and the one after the last heard. */
    let from = 0;
    let word = 0;
    let speaking = false;
    let timer = 0;
    let frame = 0;
    const place = () => (places[language] ??= { phrase: 0, word: 0 });
    const parts = () => {
      const script = SCRIPT[language] ?? SCRIPT.en;
      return (again ?? script[place().phrase % script.length]).split(" ");
    };
    const heard = (settled: boolean) =>
      parts()
        .slice(from, word)
        // The two newest may still be heard wrongly.
        .map((part, i) =>
          part.replace(
            /\[(.+)\|(.+)\]/,
            settled || from + i < word - 2 ? "$2" : "$1",
          ),
        )
        .join(" ");
    const finish = () => {
      if (word > from) events.onFinal(heard(true));
      const done = word >= parts().length;
      if (again) again = undefined;
      else
        places[language] = done
          ? { phrase: place().phrase + 1, word: 0 }
          : { ...place(), word };
      from = word = place().word;
    };
    const step = () => {
      speaking = true;
      word++;
      events.onInterim(heard(false));
      if (word < parts().length) return wait(190 + Math.random() * 190);
      timer = window.setTimeout(() => {
        const once = !!again;
        finish();
        speaking = false;
        if (!once) wait(1100);
      }, 300);
    };
    const wait = (ms: number) => {
      timer = window.setTimeout(step, ms);
    };
    const loudness = () => {
      const t = performance.now() / 1000;
      events.onLevel(
        speaking
          ? 0.35 + 0.3 * Math.abs(Math.sin(t * 5.1) * Math.sin(t * 1.7 + 1))
          : 0.03,
      );
      frame = requestAnimationFrame(loudness);
    };
    const quiet = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
    if (!again) from = word = place().word;
    wait(450);
    frame = requestAnimationFrame(loudness);
    return {
      stop() {
        quiet();
        timer = window.setTimeout(() => {
          finish();
          events.onEnd();
        }, 250);
      },
      cancel: quiet,
      setLanguage(next) {
        clearTimeout(timer);
        finish();
        language = next;
        from = word = place().word;
        wait(500);
      },
      settle() {
        from = word;
      },
    };
  },
};

/** A voice that says what a test tells it to, through `window.fadenVoice`. */
export type TestVoice = {
  language: string;
  listening: boolean;
  hear: VoiceEvents;
};
/** How far each language is, through `window.fadenLanguages`; ready unless a
 *  test says otherwise. */
export type TestLanguages = {
  set(code: string, state: LanguageState): void;
  /** These are in one file from now on. */
  share(codes: string[]): void;
  /** The ones the writer asked for. */
  asked: string[];
};
const states: Record<string, LanguageState> = {};
let shared: string[] = [];
const watching = new Set<() => void>();
const asked: string[] = [];
/** What waits for the end of the recording that was stopped last; null once
 *  it has ended. */
let ending: (() => void)[] | null = null;
export const testVoice: Voice = {
  language: (code) => states[code] ?? READY,
  files: () => [
    shared,
    ...SPOKEN_LANGUAGES.flatMap(({ code }) =>
      shared.includes(code) ? [] : [[code]],
    ),
  ],
  together: (code) =>
    shared.includes(code) ? shared.filter((other) => other !== code) : [],
  subscribe(notify) {
    watching.add(notify);
    (window as unknown as { fadenLanguages: TestLanguages }).fadenLanguages = {
      set(code, state) {
        for (const one of [code, ...testVoice.together(code)])
          states[one] = state;
        watching.forEach((notify) => notify());
      },
      share: (codes) => void (shared = codes),
      asked,
    };
    return () => void watching.delete(notify);
  },
  download: (code) => void asked.push(code),
  cancel() {},
  remove() {},
  listen(language, events): Listening {
    let pending = "";
    // As the device's voice does it: these words come after the last ones.
    let before = ending;
    before?.push(() => (before = null));
    const tell = (heard: () => void) =>
      before ? void before.push(heard) : heard();
    const settle = () => {
      const words = pending;
      pending = "";
      if (words) events.onFinal(words);
    };
    const test: TestVoice = {
      language,
      listening: true,
      hear: {
        ...events,
        onInterim: (words) => tell(() => events.onInterim((pending = words))),
        onFinal: (words) =>
          tell(() => {
            pending = "";
            events.onFinal(words);
          }),
      },
    };
    (window as unknown as { fadenVoice: TestVoice }).fadenVoice = test;
    return {
      stop() {
        test.listening = false;
        const waiting: (() => void)[] = (ending = []);
        setTimeout(() => {
          settle();
          events.onEnd();
          if (ending === waiting) ending = null;
          waiting.forEach((tell) => tell());
        });
      },
      cancel() {
        test.listening = false;
      },
      setLanguage(next) {
        settle();
        test.language = next;
      },
      settle() {
        pending = "";
      },
    };
  },
};
