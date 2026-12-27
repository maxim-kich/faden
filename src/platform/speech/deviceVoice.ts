// The voice that listens for real, on this device: the microphone
// (microphone.ts), an engine in a worker of its own (worker.ts), and the
// languages the writer has downloaded (files.ts). Neither the sound nor the
// words go anywhere else. The engine loads when dictation starts.
import { heardWords } from "../../core/heardWords";
import type { Listening, Voice, VoiceError, VoiceEvents } from "../voice";
import {
  cancelDownload,
  downloadLanguage,
  followFiles,
  languageState,
  lookAtFiles,
  removeLanguage,
  subscribeFiles,
} from "./files";
import { fileWith, LANGUAGE_FILES } from "./kept";
import { openMicrophone } from "./microphone";
import SpeechWorker from "./worker?worker";
import type { FromWorker, ToWorker } from "./worker";

/** Unused for this long, the engine goes and frees its memory. */
const REST = 2 * 60_000;

// One for the page, so that the engine and its languages load once.
let worker: Worker | null = null;
let resting = 0;
/** The engine tells nothing for this long, with last words to come: it is
 *  stuck. A slow device may well take many seconds over them. */
const STUCK = 60_000;
let turns = 0;
let stuck = 0;
/** The turns that were stopped, whose last words are still to come. */
const lasts = new Set<number>();
function watch() {
  clearTimeout(stuck);
  if (lasts.size) stuck = window.setTimeout(failed, STUCK);
}
/** The engine is gone. The next dictation starts another one. */
function failed() {
  rest();
  for (const [turn, hear] of [...waiting])
    hear({ turn, is: "failed", missing: false });
}
const waiting = new Map<number, (message: FromWorker) => void>();
function tell(message: ToWorker, transfer: Transferable[] = []) {
  if (!worker) {
    worker = new SpeechWorker();
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      watch();
      waiting.get(data.turn)?.(data);
    };
    worker.onerror = (event) => {
      console.error(event.message);
      failed();
    };
  }
  worker.postMessage(message, transfer);
}
/** No more sound: the last words of this turn are asked for. */
function last(turn: number) {
  tell({ do: "stop", turn });
  lasts.add(turn);
  watch();
}
function rest() {
  worker?.terminate();
  worker = null;
}
function done(turn: number) {
  waiting.delete(turn);
  lasts.delete(turn);
  watch();
  clearTimeout(resting);
  if (!waiting.size) resting = window.setTimeout(rest, REST);
}

function listen(first: string, events: VoiceEvents): Listening {
  const words = heardWords(events);
  let turn = 0;
  let stopping = false;
  let ended = false;
  let letGo = () => {};
  const end = (error?: VoiceError) => {
    if (ended) return;
    ended = true;
    letGo();
    done(turn);
    events.onEnd(error);
  };
  const begin = (language: string) => {
    if (languageState(language)?.state !== "ready")
      return queueMicrotask(() => end("no-language"));
    const mine = (turn = ++turns);
    clearTimeout(resting);
    waiting.set(mine, (message) => {
      if (message.is !== "heard") done(mine);
      if (ended) return;
      if (message.is === "heard") words.hear(message.settled, message.open);
      else if (message.is === "ended") {
        words.reset();
        if (mine === turn) end();
      } else {
        if (message.missing) void lookAtFiles().catch(console.error);
        end(message.missing ? "no-language" : "other");
      }
    });
    tell({ do: "start", turn, language });
  };
  begin(first);
  if (turn)
    letGo = openMicrophone(
      (sound) => {
        const power =
          sound.reduce((sum, value) => sum + value * value, 0) / sound.length;
        events.onLevel(Math.min(1, Math.sqrt(power) * 7));
        tell({ do: "sound", turn, sound }, [sound.buffer]);
      },
      (error) => {
        tell({ do: "cancel", turn });
        end(error);
      },
    );
  return {
    stop() {
      if (stopping || ended) return;
      stopping = true;
      letGo();
      last(turn);
    },
    cancel() {
      if (ended) return;
      ended = true;
      letGo();
      tell({ do: "cancel", turn });
      done(turn);
    },
    setLanguage(next) {
      if (stopping || ended) return;
      // The words so far still come, before the new ones.
      last(turn);
      begin(next);
    },
    settle: words.settle,
  };
}

const voice: Voice = {
  madeWith: {
    name: "tinyasr",
    license: "GPL 3.0 or later",
    url: "https://github.com/maxim-kich/faden/tree/main/speech#readme",
  },
  language: languageState,
  files: () => LANGUAGE_FILES.map(({ languages }) => languages),
  together: (code) =>
    (fileWith(code)?.languages ?? []).filter((other) => other !== code),
  subscribe: subscribeFiles,
  download: (code) => void downloadLanguage(code),
  cancel: (code) => void cancelDownload(code).catch(console.error),
  remove: (code, keep) => void removeLanguage(code, keep).catch(console.error),
  listen,
};

/** Null where the browser lacks something it needs. */
export async function deviceVoice(): Promise<Voice | null> {
  if (
    !navigator.mediaDevices ||
    !navigator.locks ||
    typeof AudioWorkletNode === "undefined" ||
    typeof DecompressionStream === "undefined"
  )
    return null;
  try {
    await followFiles();
    return voice;
  } catch (error) {
    // Private windows of some browsers keep no files.
    console.error(error);
    return null;
  }
}
