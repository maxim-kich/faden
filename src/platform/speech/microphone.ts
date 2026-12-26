// The microphone's sound, for the engine. Sound never leaves the page and its
// worker.
import type { VoiceError } from "../voice";
// A file of its own: the page's rules allow no script from a data address.
import captureUrl from "./capture.js?url&no-inline";

/** Some set-ups give nothing but silence unless the browser works on the
 *  sound: after this many samples without any (2 s), it is asked to. */
const SILENT_FOR = 2 * 16000;
const SILENCE = 0.001;

/** Opens the microphone and tells of its sound in pieces of 40 ms, mono,
 *  16,000 samples a second. Returns what lets go of it, at any time, also
 *  while it is still opening; nothing is told afterwards. */
export function openMicrophone(
  onSound: (sound: Float32Array<ArrayBuffer>) => void,
  onFail: (error: VoiceError) => void,
): () => void {
  let closed = false;
  let release = () => {};
  const close = () => {
    closed = true;
    release();
  };
  const fail = (error: VoiceError) => {
    if (closed) return;
    close();
    onFail(error);
  };

  /** `raw`: as it is, which is what the engine learned from. */
  async function open(raw: boolean) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: !raw,
        noiseSuppression: !raw,
        autoGainControl: !raw,
      },
    });
    let context: AudioContext | undefined;
    release = () => {
      release = () => {};
      stream.getTracks().forEach((track) => track.stop());
      void context?.close();
    };
    if (closed) return release();
    // Unplugged, or no longer allowed.
    for (const track of stream.getTracks())
      track.addEventListener("ended", () => fail("no-microphone"));
    // Nothing is played, so no loudspeaker is needed: one that is missing or
    // busy would stop the sound. Browsers that don't know the option skip it.
    context = new AudioContext({ sinkId: { type: "none" } } as object);
    await context.audioWorklet.addModule(captureUrl);
    if (closed) return;
    const node = new AudioWorkletNode(context, "faden-capture", {
      channelCount: 1,
      channelCountMode: "explicit",
      numberOfOutputs: 0,
    });
    let silent = raw ? 0 : Infinity;
    node.port.onmessage = ({
      data,
    }: MessageEvent<Float32Array<ArrayBuffer>>) => {
      if (closed) return;
      if (silent < SILENT_FOR) {
        const sound = data.some((value) => Math.abs(value) >= SILENCE);
        silent = sound ? Infinity : silent + data.length;
        if (!sound && silent >= SILENT_FOR) {
          release();
          return void open(false).catch(failed);
        }
      }
      onSound(data);
    };
    context.createMediaStreamSource(stream).connect(node);
    void context.resume();
  }
  const failed = (error: DOMException) => {
    if (closed) return;
    console.error(error);
    fail(
      error.name === "NotAllowedError" || error.name === "SecurityError"
        ? "blocked"
        : error.name === "NotFoundError"
          ? "no-microphone"
          : "other",
    );
  };
  void open(true).catch(failed);
  return close;
}
