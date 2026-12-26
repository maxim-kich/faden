// The files dictation needs, and those of them that are on this device: the
// engine, and one file for each group of languages. Read by the page and by
// the engine's worker. What downloads them is files.ts.
import manifest from "./manifest.json";

export type SpeechFile = { name: string; size: number; sum: string };
export type LanguageFile = SpeechFile & { languages: string[] };

/** In the files' address. Under one version no file ever changes. */
export const SPEECH_VERSION = manifest.version;
export const ENGINE_FILES: SpeechFile[] = manifest.engine;
export const LANGUAGE_FILES: LanguageFile[] = manifest.languages;
export const fileWith = (language: string) =>
  LANGUAGE_FILES.find(({ languages }) => languages.includes(language));

// New name, apart from the offline worker's caches: see
// tests/kept-names.test.js.
export const SPEECH_CACHE = "faden-speech";
/** Kept by what is in them, so another version downloads only what changed.
 *  A cache takes web addresses only; nothing is ever asked at this one. */
export const keyOf = ({ sum }: SpeechFile) => `https://speech.invalid/${sum}`;

/** A file that is on this device, unpacked. Null if it isn't. */
export async function readKept(
  file: SpeechFile,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const kept = await (await caches.open(SPEECH_CACHE)).match(keyOf(file));
  if (!kept?.body) return null;
  const body = file.name.endsWith(".gz")
    ? kept.body.pipeThrough(new DecompressionStream("gzip"))
    : kept.body;
  return new Uint8Array(await new Response(body).arrayBuffer());
}
