// Runs on the audio thread: the microphone's sound at 16,000 samples a second,
// in pieces of 40 ms.
const RATE = 16000;
const PIECE = 640;
const REACH = 24; // Samples of the input on each side of one of the output.

class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / RATE;
    // Keeps what is above 7.2 kHz out, which would fold back as noise.
    this.cut = Math.min(1, (2 * 7200) / sampleRate);
    this.input = new Float32Array(2 * REACH);
    this.next = REACH;
    this.piece = new Float32Array(PIECE);
    this.filled = 0;
  }
  weight(distance) {
    if (Math.abs(distance) >= REACH) return 0;
    const x = Math.PI * distance * this.cut;
    const sinc = x ? Math.sin(x) / x : 1;
    return (
      this.cut * sinc * (0.5 + 0.5 * Math.cos((Math.PI * distance) / REACH))
    );
  }
  process([[sound]]) {
    if (!sound) return true;
    const all = new Float32Array(this.input.length + sound.length);
    all.set(this.input);
    all.set(sound, this.input.length);
    while (this.next + REACH < all.length) {
      const middle = Math.floor(this.next);
      let sum = 0;
      for (let i = middle - REACH + 1; i <= middle + REACH; i++)
        sum += all[i] * this.weight(i - this.next);
      this.piece[this.filled++] = sum;
      this.next += this.ratio;
      if (this.filled === PIECE) {
        this.port.postMessage(this.piece, [this.piece.buffer]);
        this.piece = new Float32Array(PIECE);
        this.filled = 0;
      }
    }
    const drop = Math.max(0, Math.floor(this.next) - REACH);
    this.input = all.slice(drop);
    this.next -= drop;
    return true;
  }
}
registerProcessor("faden-capture", Capture);
