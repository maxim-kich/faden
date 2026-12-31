// What an answer of the account server means (docs/maintainers/accounts.md has
// them all). The sentences for a writer are the screens'.

import { isHex } from "./kept";

/** An answer the server gives, by its status and its one word. Only these
 *  mean anything. */
const WORDS = {
  "400 bad-request": "bad-request",
  "401 signed-out": "signed-out",
  "401 wrong-code": "wrong-code",
  "403 proof": "proof",
  "403 wrong-device": "refused",
  "404 not-found": "gone",
  "409 other-set": "overtaken",
  "409 older": "overtaken",
  "409 different": "overtaken",
  "409 taken": "taken",
  "409 changed": "refused",
  "409 out-of-order": "refused",
  "410 code-over": "code-over",
  "429 too-many": "wait",
} as const;

export type Problem = {
  is:
    | (typeof WORDS)[keyof typeof WORDS]
    /** No connection, or nothing in time. What was asked for may have
     *  happened all the same. */
    | "no-answer"
    /** Accounts can't be reached now, or this isn't our server's answer: a
     *  hotel's sign-in page, say. Never means signed out. */
    | "not-available"
    /** The sign-in on this device, or its keys, are others by now. */
    | "changed"
    /** This browser can't keep a sign-in, or not read it. */
    | "not-kept"
    /** What is kept here was written by a newer Faden, or is damaged. */
    | "newer"
    | "damaged";
  /** With `wrong-code`: how many tries are left. */
  left?: number;
};
export type Answer = { is: "ok"; body: Record<string, unknown> } | Problem;

/** `body`: what the answer's JSON says; undefined if it isn't JSON. An answer
 *  without content has none to say. */
export function readAnswer(status: number, body: unknown): Answer {
  const said =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : null;
  if (status === 204) return { is: "ok", body: {} };
  if (said && (status === 200 || status === 201))
    return { is: "ok", body: said };
  const word = `${status} ${said?.error}`;
  if (!Object.hasOwn(WORDS, word)) return { is: "not-available" };
  const is = WORDS[word as keyof typeof WORDS];
  return is === "wrong-code" && typeof said?.left === "number"
    ? { is, left: said.left }
    : { is };
}

export type Device = {
  id: string;
  /** What the device calls itself. Anybody signed in to the account can set
   *  it: show it as plain text on one line. */
  name: string;
  /** When it was added, in milliseconds. */
  added: number;
  /** The day it was last seen, counted from 1970-01-01 UTC. */
  seenDay: number;
  this: boolean;
};
export const readDevices = (value: unknown): Device[] | null =>
  Array.isArray(value) &&
  value.every(
    (d) =>
      isHex(d?.id, 16) &&
      typeof d.name === "string" &&
      Number.isFinite(d.added) &&
      Number.isFinite(d.seenDay) &&
      typeof d.this === "boolean",
  )
    ? value
    : null;

/** What this device calls itself in the account's list: "iPhone, Safari". An
 *  iPad says that it is a Mac, and only its touch screen tells. */
export function deviceName(userAgent: string, touchPoints: number) {
  const first = (names: [RegExp, string][], other: string) =>
    names.find(([is]) => is.test(userAgent))?.[1] ?? other;
  const device = first(
    [
      [/iPhone/, "iPhone"],
      [touchPoints > 1 ? /iPad|Macintosh/ : /iPad/, "iPad"],
      [/Macintosh/, "Mac"],
      [/Android/, "Android"],
      [/Windows/, "Windows"],
      [/CrOS/, "Chromebook"],
      [/Linux/, "Linux"],
    ],
    "Device",
  );
  const browser = first(
    [
      [/Edg(iOS|A)?\//, "Edge"],
      [/OPR\//, "Opera"],
      [/SamsungBrowser\//, "Samsung Internet"],
      [/Firefox\/|FxiOS\//, "Firefox"],
      [/Chrome\/|CriOS\//, "Chrome"],
      [/Safari\//, "Safari"],
    ],
    "browser",
  );
  return `${device}, ${browser}`;
}
/** Where something was done, by that name. */
export function onDevice(name: string) {
  const kind = name.split(",")[0];
  if (/^(iPhone|iPad|Mac|Chromebook)$/.test(kind)) return `on your ${kind}`;
  if (kind === "Android") return "on your Android device";
  if (/^(Windows|Linux)$/.test(kind)) return `on your ${kind} computer`;
  return "on another device";
}
