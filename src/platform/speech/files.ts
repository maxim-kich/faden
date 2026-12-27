// Downloads the languages the writer asks for, each once, and takes them off
// the device again. They come from this site; the desktop app's page has no
// site of its own and asks the web app's. A file is checked before it is
// kept, so what is kept is whole.
//
// Several languages share a file. Tabs share the files: a lock for each file
// has only one tab at a time download or remove it, and they tell each other
// when something changed.
import { desktop } from "../../desktop";
import type { DownloadProblem, LanguageState } from "../voice";
import {
  ENGINE_FILES,
  fileWith,
  keyOf,
  LANGUAGE_FILES,
  SPEECH_CACHE,
  SPEECH_VERSION,
  type LanguageFile,
  type SpeechFile,
} from "./kept";

const source = () =>
  `${desktop ? "https://writer.fdn.md" : ""}/speech/${SPEECH_VERSION}/`;

/** How far each file is, by its name. */
const states = new Map<string, LanguageState>();
/** The downloads of this tab that weren't stopped. */
const loading = new Map<string, AbortController>();
const listeners = new Set<() => void>();
let tabs: BroadcastChannel | undefined;

function put({ name }: LanguageFile, state: LanguageState) {
  if (JSON.stringify(states.get(name)) === JSON.stringify(state)) return;
  states.set(name, state);
  listeners.forEach((notify) => notify());
}

const sizeOf = (files: SpeechFile[]) =>
  files.reduce((sum, { size }) => sum + size, 0);

/** Looks at what is on this device. */
export async function lookAtFiles() {
  const cache = await caches.open(SPEECH_CACHE);
  const kept = new Set((await cache.keys()).map(({ url }) => url));
  for (const file of LANGUAGE_FILES) {
    if (loading.has(file.name)) continue;
    const missing = [...ENGINE_FILES, file].filter(
      (one) => !kept.has(keyOf(one)),
    );
    const size = sizeOf(missing);
    const before = states.get(file.name);
    // Kept as it came: it takes as much space as it was to download.
    if (!missing.length) put(file, { state: "ready", size: file.size });
    // What went wrong stays on the screen.
    else if (before?.state === "failed") put(file, { ...before, size });
    else put(file, { state: "available", size });
  }
}

/** Looks, and from then on keeps up with the other tabs. */
export async function followFiles() {
  await lookAtFiles();
  if (tabs) return;
  tabs = new BroadcastChannel(SPEECH_CACHE);
  tabs.onmessage = ({ data }: MessageEvent<{ stop?: string }>) => {
    if (data.stop) stop(data.stop);
    void lookAtFiles().catch(console.error);
  };
}
const tellTabs = (message: { stop?: string } = {}) =>
  tabs?.postMessage(message);

export const languageState = (code: string): LanguageState | null =>
  states.get(fileWith(code)?.name ?? "") ?? null;
export function subscribeFiles(notify: () => void) {
  listeners.add(notify);
  return () => void listeners.delete(notify);
}

class Problem extends Error {
  constructor(readonly why: DownloadProblem) {
    super(why);
  }
}
function problemOf(error: unknown): DownloadProblem {
  if (error instanceof Problem) return error.why;
  const { name } = error as Error;
  if (name === "QuotaExceededError") return "full";
  // What `fetch` throws without a connection, or once it breaks.
  return name === "TypeError" || name === "NetworkError"
    ? "network"
    : "unavailable";
}

const lock = (
  file: SpeechFile,
  signal: AbortSignal | undefined,
  work: () => Promise<unknown>,
) => navigator.locks.request(`${SPEECH_CACHE}.${file.sum}`, { signal }, work);

async function fetchFile(
  { name, size, sum }: SpeechFile,
  signal: AbortSignal,
  onBytes: (count: number) => void,
) {
  const response = await fetch(source() + name, {
    signal,
    credentials: "omit",
    // It would be kept twice, and a damaged one would come back on a retry.
    cache: "no-store",
  });
  if (!response.ok || !response.body) throw new Problem("unavailable");
  const data = new Uint8Array(size);
  const reader = response.body.getReader();
  let at = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (at + value.length > size) throw new Problem("damaged");
    data.set(value, at);
    at += value.length;
    onBytes(value.length);
  }
  const hash = await crypto.subtle.digest("SHA-256", data);
  const found = Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (at !== size || found !== sum) throw new Problem("damaged");
  return data;
}

/** Downloads the language's file, and the engine if it isn't here yet. */
export async function downloadLanguage(code: string) {
  const file = fileWith(code);
  if (!file || loading.has(file.name)) return;
  const { name } = file;
  const stopping = new AbortController();
  const { signal } = stopping;
  loading.set(name, stopping);
  const size = states.get(name)?.size ?? file.size;
  put(file, { state: "downloading", progress: 0, size });
  let why: DownloadProblem | null = null;
  try {
    const cache = await caches.open(SPEECH_CACHE);
    const kept = async (one: SpeechFile) => !!(await cache.match(keyOf(one)));
    const files: SpeechFile[] = [];
    for (const one of [...ENGINE_FILES, file])
      if (!(await kept(one))) files.push(one);
    const total = sizeOf(files);
    let done = 0;
    for (const one of files)
      await lock(one, signal, async () => {
        signal.throwIfAborted();
        // Another tab, or another language, may have brought it meanwhile.
        if (await kept(one)) return void (done += one.size);
        const data = await fetchFile(one, signal, (count) => {
          done += count;
          const progress = Math.floor((done / total) * 100) / 100;
          if (loading.get(name) === stopping)
            put(file, { state: "downloading", progress, size: total });
        });
        signal.throwIfAborted();
        // Its length, for Space used in Settings (storage/storageStatus.ts).
        const headers = { "Content-Length": `${data.length}` };
        await cache.put(keyOf(one), new Response(data, { headers }));
      });
  } catch (error) {
    if (!signal.aborted) console.error(error);
    why = problemOf(error);
  }
  // Stopped: what stopped it says how things are.
  if (loading.get(name) !== stopping) return;
  loading.delete(name);
  if (why) put(file, { state: "failed", why, size });
  await lookAtFiles().catch(console.error);
  tellTabs();
}

function stop(name: string) {
  loading.get(name)?.abort();
  loading.delete(name);
}

/** Stops the download of the language's file, here only. */
export async function cancelDownload(code: string) {
  const file = fileWith(code);
  if (!file) return;
  stop(file.name);
  put(file, { state: "available", size: file.size });
  await lookAtFiles();
}

/** Takes the language's file off this device, or stops its download, in
 *  every tab; not if one of the languages in `keep` is in it. */
export async function removeLanguage(code: string, keep: string[]) {
  const file = fileWith(code);
  if (!file || file.languages.some((one) => keep.includes(one))) return;
  stop(file.name);
  tellTabs({ stop: file.name });
  put(file, { state: "available", size: file.size });
  // Behind a download that is just being kept.
  await lock(file, undefined, async () =>
    (await caches.open(SPEECH_CACHE)).delete(keyOf(file)),
  );
  await lookAtFiles();
  tellTabs();
}
