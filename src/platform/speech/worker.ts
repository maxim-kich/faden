// The engine's own thread. Sound that comes in while it computes waits here.
import type { Listener, SpeechEngine } from "./engine";
import { ENGINE_FILES, fileWith, readKept, type SpeechFile } from "./kept";
import { tinyasr } from "./tinyasr";

/** `turn`: one language of one dictation. */
export type ToWorker = { turn: number } & (
  | { do: "start"; language: string }
  | { do: "sound"; sound: Float32Array }
  | { do: "stop" }
  | { do: "cancel" }
);
export type FromWorker = { turn: number } & (
  | { is: "heard"; settled: string; open: string }
  | { is: "ended" }
  /** `missing`: a file isn't on this device any more. */
  | { is: "failed"; missing: boolean }
);

class Missing extends Error {}
async function read(file: SpeechFile) {
  const data = await readKept(file);
  if (!data) throw new Missing(`${file.name} isn't on this device`);
  return data;
}
const engineFile = (name: string) =>
  read(ENGINE_FILES.find((file) => file.name === name)!);

/** A small module with one relaxed SIMD instruction: where that isn't known
 *  (some versions of Safari), the other file does the same, slower. */
const relaxed = () =>
  WebAssembly.validate(
    new Uint8Array([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15,
      1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253, 128, 2, 11,
    ]),
  );

let engine: SpeechEngine | undefined;
async function listen(language: string): Promise<Listener> {
  engine ??= await tinyasr(
    await engineFile(relaxed() ? "tinyasr-relaxed.wasm" : "tinyasr.wasm"),
    await engineFile("silero_vad.onnx.gz"),
  );
  if (!engine.loaded(language)) {
    const file = fileWith(language)!;
    engine.load(file.languages, await read(file));
  }
  return engine.listen(language);
}

const inbox: ToWorker[] = [];
let busy = false;
let current: { turn: number; listener: Listener } | null = null;

async function handle(message: ToWorker) {
  const { turn } = message;
  if (message.do === "start") {
    current?.listener.drop();
    current = null;
    current = { turn, listener: await listen(message.language) };
    return;
  }
  if (current?.turn !== turn) return;
  const { listener } = current;
  const tell = (words: { settled: string; open: string } | null) =>
    words && say({ turn, is: "heard", ...words });
  if (message.do === "sound") {
    // With all that has come in meanwhile, in one piece.
    const pieces = [message.sound];
    for (let next = inbox[0]; next?.do === "sound"; next = inbox[0]) {
      pieces.push(next.sound);
      inbox.shift();
    }
    const sound = new Float32Array(
      pieces.reduce((sum, { length }) => sum + length, 0),
    );
    let at = 0;
    for (const piece of pieces) {
      sound.set(piece, at);
      at += piece.length;
    }
    return void tell(listener.push(sound));
  }
  current = null;
  if (message.do === "cancel") return listener.drop();
  tell(listener.finish());
  say({ turn, is: "ended" });
}

const say = (message: FromWorker) => postMessage(message);
onmessage = async ({ data }: MessageEvent<ToWorker>) => {
  // Its sound needs no listening to any more.
  if (data.do === "cancel")
    for (let i = inbox.length - 1; i >= 0; i--)
      if (inbox[i].turn === data.turn && inbox[i].do === "sound")
        inbox.splice(i, 1);
  inbox.push(data);
  if (busy) return;
  busy = true;
  for (let next = inbox.shift(); next; next = inbox.shift())
    try {
      await handle(next);
    } catch (error) {
      console.error(error);
      const missing = error instanceof Missing;
      say({ turn: next.turn, is: "failed", missing });
    }
  busy = false;
};
