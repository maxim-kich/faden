// What of a proofread is kept on the device, so a reload or a closed tab
// doesn't lose it: waiting suggestions, a running proofread's progress,
// and the closing items the writer hasn't dismissed.
//
// A record never holds the text, only its fingerprint: a reload brings a
// record back only onto the very text it was written for, and every place
// in it is exactly where the live engine had it then. Nothing is ever
// rebuilt by comparing two texts: that can't tell apart two paragraphs
// that read the same.
//
// Kept apart from the writing (src/platform/proofreadStore.ts): never in a
// backup, an export or History. The key is never in it.
import { PROOFREAD_KINDS, type ProofreadEdit } from "./proofread";
import type { TextRange } from "./textChanges";

/** The format of every record. A record of any other is discarded. */
export const KEPT_VERSION = 1;
/** Records older than this are discarded when read. */
export const KEPT_DAYS = 30;
/** How often a running proofread may go on after a reload. */
export const MOST_RESUMES = 3;

/** Where records are kept. Writes are in the order they are made. */
export type ProofreadStore = {
  put(id: string, record: KeptRecord): Promise<void>;
  remove(id: string): Promise<void>;
};

/** A text, told apart from every other: the SHA-256 of its UTF-8 (hex)
 *  and its length, both without the line breaks and spaces at its very
 *  end, which one form of a file writes and the other doesn't. */
export type Fingerprint = { hash: string; length: number };

/** Which text a proofread followed: the visual editor's writing of the
 *  file, or the stored text (the source view, or the file closed). */
export type KeptForm = "editor" | "stored";

/** A part of a proofread whose request failed, as kept. */
export type KeptFailure = TextRange & { kind: string; message: string };

type Base = {
  v: typeof KEPT_VERSION;
  id: string;
  docId: string;
  /** When it was written, in milliseconds. */
  savedAt: number;
  /** The text the proofread follows now: every place below is in it. */
  text: Fingerprint;
  form: KeptForm;
  whole: boolean;
  range: TextRange;
};

/** A proofread whose suggestions wait for the writer. */
export type KeptReady = Base & {
  kind: "ready";
  suggestions: (ProofreadEdit & { id: string })[];
  count: number;
  stale: number;
  failed: { parts: number; message: string } | null;
  /** The screen's own (the review's tally so far). */
  extra: unknown;
};

/** A proofread still running. */
export type KeptRunning = Base & {
  kind: "running";
  /** The text it started on. Only while that is the text now too (the
   *  writer changed nothing since) are its pieces cut again and the rest
   *  sent; otherwise what it found stays and it ends. */
  started: Fingerprint;
  /** The most requests it may make, as allowed when it started. */
  most: number;
  pieces: number;
  /** The pieces done, answered or failed, by their place in the list. */
  done: number[];
  /** What the pieces done found, in the text it follows now. */
  edits: ProofreadEdit[];
  failures: KeptFailure[];
  answered: number;
  /** Requests made, counted before each is sent. */
  requests: number;
  resumes: number;
  /** The provider it asks, by its id in Settings → AI (AiProvider.id); not
   *  in records from before there were several. */
  provider?: string;
  /** Where that provider's requests went: its address and model. It goes
   *  on only while they are what they were. */
  providerTarget?: string;
};

/** A closing item beside the text (the screen's). */
export type KeptNotice = Base & { kind: "notice"; notice: unknown };

export type KeptRecord = KeptReady | KeptRunning | KeptNotice;

/** Where a text ends before the line breaks and spaces at its very end. */
export const keptTextEnd = (text: string) =>
  text.replace(/[ \t\r\n]+$/, "").length;

/** The text's fingerprint. */
export function fingerprint(text: string): Fingerprint {
  const body = text.slice(0, keptTextEnd(text));
  return { hash: sha256(new TextEncoder().encode(body)), length: body.length };
}

/** Whether `text` is the text `kept` was taken of. */
export const isText = (kept: Fingerprint, text: string) =>
  keptTextEnd(text) === kept.length && fingerprint(text).hash === kept.hash;

/** Whether two fingerprints are of one text. */
export const sameFingerprint = (a: Fingerprint, b: Fingerprint) =>
  a.length === b.length && a.hash === b.hash;

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 of `bytes`, in hex: synchronous, as a write needs it at once. */
function sha256(bytes: Uint8Array): string {
  const bits = bytes.length * 8;
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bits / 2 ** 32));
  view.setUint32(padded.length - 4, bits >>> 0);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const r = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let at = 0; at < padded.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = r(w[i - 15], 7) ^ r(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = r(w[i - 2], 17) ^ r(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let i = 0; i < 64; i++) {
      const t1 =
        (k +
          (r(e, 6) ^ r(e, 11) ^ r(e, 25)) +
          ((e & f) ^ (~e & g)) +
          K[i] +
          w[i]) >>>
        0;
      const t2 =
        ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      k = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += k;
  }
  return [...h].map((x) => x.toString(16).padStart(8, "0")).join("");
}

const isObject = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
const isCount = (x: unknown): x is number =>
  typeof x === "number" && Number.isInteger(x) && x >= 0;
const isRange = (
  x: unknown,
  length = Number.MAX_SAFE_INTEGER,
): x is TextRange & Record<string, unknown> =>
  isObject(x) &&
  isCount(x.from) &&
  isCount(x.to) &&
  x.from <= x.to &&
  x.to <= length;
const isFingerprint = (x: unknown): x is Fingerprint =>
  isObject(x) &&
  typeof x.hash === "string" &&
  /^[0-9a-f]{64}$/.test(x.hash) &&
  isCount(x.length);
/** An edit's shape; whether its words are at its place is checked
 *  against the text when it is brought back. */
const isEdit = (
  x: unknown,
  length: number,
): x is ProofreadEdit & Record<string, unknown> =>
  isRange(x, length) &&
  typeof x.original === "string" &&
  x.original.length === x.to - x.from &&
  typeof x.replacement === "string" &&
  PROOFREAD_KINDS.includes(x.kind as never) &&
  typeof x.reason === "string" &&
  typeof x.syntax === "boolean";

/**
 * A record as read from storage, or null when it can't be used: another
 * format (any before this one too), older than KEPT_DAYS, or anything in
 * it that doesn't hold up. Such a record is discarded, never shown.
 */
export function readKept(raw: unknown, now: number): KeptRecord | null {
  if (!isObject(raw) || raw.v !== KEPT_VERSION) return null;
  const { id, docId, savedAt, text, whole, range } = raw;
  if (
    typeof id !== "string" ||
    typeof docId !== "string" ||
    typeof savedAt !== "number" ||
    !(now - savedAt < KEPT_DAYS * 24 * 60 * 60 * 1000) ||
    typeof whole !== "boolean" ||
    !isFingerprint(text) ||
    (raw.form !== "editor" && raw.form !== "stored") ||
    !isRange(range) ||
    "markdown" in raw
  )
    return null;
  if (raw.kind === "notice") return raw as KeptNotice;
  if (raw.kind === "ready") {
    const { suggestions, count, stale, failed } = raw;
    if (
      !Array.isArray(suggestions) ||
      !suggestions.every(
        (s) => isEdit(s, text.length) && typeof s.id === "string",
      ) ||
      !isCount(count) ||
      !isCount(stale) ||
      !(
        failed === null ||
        (isObject(failed) &&
          isCount(failed.parts) &&
          typeof failed.message === "string")
      )
    )
      return null;
    return raw as KeptReady;
  }
  if (raw.kind === "running") {
    const { started, pieces, done, edits, failures, answered } = raw;
    if (
      !isFingerprint(started) ||
      !isCount(raw.most) ||
      !isCount(pieces) ||
      !Array.isArray(done) ||
      !done.every((i) => isCount(i) && i < pieces) ||
      !Array.isArray(edits) ||
      !edits.every((e) => isEdit(e, text.length)) ||
      !Array.isArray(failures) ||
      !failures.every(
        (f) =>
          isRange(f) &&
          typeof f.kind === "string" &&
          typeof f.message === "string",
      ) ||
      !isCount(answered) ||
      !isCount(raw.requests) ||
      !isCount(raw.resumes) ||
      !(raw.provider === undefined || typeof raw.provider === "string") ||
      !(
        raw.providerTarget === undefined ||
        typeof raw.providerTarget === "string"
      )
    )
      return null;
    return raw as KeptRunning;
  }
  return null;
}
