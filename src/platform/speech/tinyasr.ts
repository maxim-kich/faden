// A thin wrapper around tinyasr's WebAssembly file, written from its C header
// (include/tinyasr.h). tinyasr is GPL-3.0-or-later: the file is downloaded
// with the first language, and isn't in this repository.
import type { Listener, SpeechEngine } from "./engine";

type Api = {
  memory: WebAssembly.Memory;
  tinyasr_alloc(size: number): number;
  tinyasr_dealloc(at: number, size: number): void;
  tinyasr_load(
    model: number,
    modelSize: number,
    vad: number,
    vadSize: number,
    error: number,
    errorSize: number,
  ): number;
  tinyasr_clock(): number;
  tinyasr_session_new(
    models: number,
    language: number,
    clock: number,
    beam: number,
    lowCpu: number,
    error: number,
    errorSize: number,
  ): number;
  tinyasr_session_push(session: number, at: number, size: number): number;
  tinyasr_session_finish(session: number): number;
  tinyasr_session_free(session: number): void;
};
type Word = { text: string };
type Event =
  | { type: "commit"; words: Word[] }
  | { type: "partial"; open: Word[]; tail: Word[] }
  | { type: "eou" };

const ERROR_SIZE = 512;
/** The quickest: the best guess for each word, not several. */
const BEAM = 1;
/** Fewer passes over the open words: a quarter less work, as many mistakes. */
const LOW_CPU = 1;

const bare = (words: string) => words.replace(/\.\.\.$/, "");
const joined = (words: Word[]) =>
  words
    .map(({ text }) => text.trim())
    .filter(Boolean)
    .join(" ");

/** What tinyasr told, as words. Its three dots at the end of an open
 *  sentence say that the speaker hasn't finished it: they weren't said. */
export function readEvents(
  events: Event[],
  last = false,
): { settled: string; open: string } | null {
  const settled: Word[] = [];
  let open: string | null = null;
  for (const event of events) {
    if (event.type === "commit") {
      settled.push(...event.words);
      // Settled now: heard twice, they would stand there twice.
      open = "";
    }
    if (event.type === "partial") {
      const tail = joined(event.tail);
      const sure = joined(event.open);
      // The tail is only guessed at: the full stop before it is too, when the
      // sentence goes on.
      const goesOn = /^\p{Ll}/u.test(tail);
      open = `${goesOn ? sure.replace(/\.+$/, "") : sure} ${tail}`.trim();
    }
  }
  if (open === null && !last) return null;
  return {
    settled: last ? bare(joined(settled)) : joined(settled),
    open: bare(open ?? ""),
  };
}

export async function tinyasr(
  wasm: BufferSource,
  vad: Uint8Array,
): Promise<SpeechEngine> {
  const { instance } = await WebAssembly.instantiate(wasm, {
    env: { now: () => performance.now() / 1000 },
  });
  const api = instance.exports as unknown as Api;
  // Looked up each time: the memory's buffer is another one after it grows.
  const bytes = () => new Uint8Array(api.memory.buffer);
  const read = (at: number) => {
    const all = bytes();
    return new TextDecoder().decode(all.slice(at, all.indexOf(0, at)));
  };
  const lend = <T>(data: Uint8Array, use: (at: number) => T): T => {
    const at = api.tinyasr_alloc(data.length);
    bytes().set(data, at);
    try {
      return use(at);
    } finally {
      api.tinyasr_dealloc(at, data.length);
    }
  };
  /** Runs what returns an object or, on failure, 0 and a reason. */
  const make = (create: (error: number) => number) =>
    lend(new Uint8Array(ERROR_SIZE), (error) => {
      const made = create(error);
      if (!made) throw new Error(read(error) || "tinyasr couldn't start");
      return made;
    });
  const told = (at: number) => JSON.parse(read(at)) as Event[];

  const models = new Map<string, number>();
  return {
    loaded: (language) => models.has(language),
    load(languages, file) {
      const model = lend(file, (at) =>
        lend(vad, (vadAt) =>
          make((error) =>
            api.tinyasr_load(
              at,
              file.length,
              vadAt,
              vad.length,
              error,
              ERROR_SIZE,
            ),
          ),
        ),
      );
      for (const language of languages) models.set(language, model);
    },
    listen(language): Listener {
      const code = new TextEncoder().encode(`${language}\0`);
      const session = lend(code, (at) =>
        make((error) =>
          api.tinyasr_session_new(
            models.get(language)!,
            at,
            api.tinyasr_clock(),
            BEAM,
            LOW_CPU,
            error,
            ERROR_SIZE,
          ),
        ),
      );
      return {
        push(sound) {
          const { buffer, byteOffset, byteLength, length } = sound;
          return lend(new Uint8Array(buffer, byteOffset, byteLength), (at) =>
            readEvents(told(api.tinyasr_session_push(session, at, length))),
          );
        },
        finish() {
          const last = told(api.tinyasr_session_finish(session));
          api.tinyasr_session_free(session);
          return { ...readEvents(last, true)!, open: "" };
        },
        drop: () => api.tinyasr_session_free(session),
      };
    },
  };
}
