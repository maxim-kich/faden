// What sync sends and gets goes through a connection: one sign-in, and the
// account's key that belongs to it. Both come from one look at what is kept,
// so nothing is ever locked with one account's key and sent under another's
// sign-in. It ends with the sign-in, in whichever tab that happens.
import type { Problem } from "../../core/account/answers";
import { forSync, signedOut, type ForSync } from "../../core/account/kept";
import {
  accountKeyFrom,
  KeysError,
  toHex,
  type AccountKey,
} from "../../keys/index";
import { look } from "./requests";
import { change, onKeptChange } from "./store";

const ROOT = "/api/sync";
/** How long a request may take: a slow phone sends 20 kB in a second. */
const LEAST_TIME = 30_000;
const BYTES_EACH_MS = 20;
/** Enough for what the server says of a request. */
const SHORT = 65_536;

export type Asked = {
  /** Those of this one request. */
  headers?: Record<string, string>;
  body?: Uint8Array<ArrayBuffer>;
  /** About how many bytes the answer has, for the time it may take. */
  expects?: number;
  /** How many it has at most: one that is longer is no answer. */
  most?: number;
};
export type Said = {
  is: "said";
  status: number;
  header(name: string): string | null;
  bytes: Uint8Array;
  /** The bytes as JSON, if they are an object. */
  json: Record<string, unknown> | null;
};
/** Why nothing was sent, or nothing can be made of it. */
export type Unsaid = {
  is: Extract<
    Problem["is"],
    "no-answer" | "changed" | "signed-out" | "not-kept" | "newer" | "damaged"
  >;
};
export type Connection = {
  account: string;
  /** This sign-in: another one has another. */
  device: string;
  /** The name of the key set. */
  set: string;
  key: AccountKey;
  /** Fires once the connection is over: nothing is sent after that, and what
   *  is under way ends. */
  over: AbortSignal;
  /** To be called when it isn't needed any more. */
  end(): void;
};

type Ask = (
  method: string,
  path: string,
  asked?: Asked,
) => Promise<Said | Unsaid>;
const asks = new WeakMap<Connection, Ask>();
/** One request through a connection, `path` after /api/sync. Never throws, and
 *  is never made again by itself. Only for platform/sync/requests.ts, which
 *  locks what it sends: a connection itself can't send anything. */
export const askThrough = (by: Connection, ...given: Parameters<Ask>) =>
  asks.get(by)!(...given);

/** The bytes of an answer. Stops at `most`, whatever the server goes on
 *  sending. */
async function bytesOf({ body }: Response, most: number) {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  const reader = body?.getReader();
  for (;;) {
    const { done, value } = (await reader?.read()) ?? { done: true };
    if (done || !value) break;
    length += value.length;
    if (length > most) throw new Error("Too long.");
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

function objectIn(bytes: Uint8Array): Said["json"] {
  try {
    const said: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof said === "object" && said && !Array.isArray(said)
      ? (said as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** A connection for the account that is signed in, or why there is none. */
export async function connection(): Promise<
  | { is: "ok"; connection: Connection }
  | Exclude<ForSync, { is: "ok" }>
  | {
      is:
        /** This browser has no cryptography, or it fails. Trying again
         *  doesn't help. */
        "no-crypto" | "not-kept" | "newer" | "damaged";
    }
> {
  const now = await look();
  if (now.is !== "ok") return now;
  const mine = forSync(now.kept);
  if (mine.is !== "ok") return mine;
  const { token, account, set } = mine;
  const { device } = now.kept.session!;
  let key: AccountKey;
  try {
    key = await accountKeyFrom(mine.key);
  } catch (error) {
    if (!(error instanceof KeysError)) throw error;
    return { is: "no-crypto" };
  }
  if (toHex(key.set) !== set) return { is: "damaged" };
  const proof = toHex(key.proofForServer());

  const over = new AbortController();
  const end = () => {
    forget();
    over.abort();
  };
  /** Why it is over, or null while it is what is kept. */
  const check = async (): Promise<Unsaid | null> => {
    const now = await look();
    if (now.is !== "ok") return now;
    const kept = forSync(now.kept);
    if (
      !over.signal.aborted &&
      kept.is === "ok" &&
      kept.token === token &&
      kept.account === account &&
      kept.set === set
    )
      return null;
    end();
    return { is: "changed" };
  };
  const forget = onKeptChange(() => void check());

  async function ask(
    method: string,
    path: string,
    { headers, body, expects = 0, most = SHORT }: Asked = {},
  ): Promise<Said | Unsaid> {
    const before = await check();
    if (before) return before;
    // It may have ended just after that look.
    if (over.signal.aborted) return { is: "changed" };
    const request = new AbortController();
    const stop = () => request.abort();
    over.signal.addEventListener("abort", stop);
    const size = Math.max(body?.length ?? 0, expects);
    const timer = setTimeout(stop, LEAST_TIME + size / BYTES_EACH_MS);
    let said: Said | null = null;
    try {
      const response = await fetch(ROOT + path, {
        method,
        headers: {
          ...headers,
          Authorization: `Bearer ${token}`,
          "Faden-Set": set,
          "Faden-Proof": proof,
        },
        ...(body && { body }),
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: request.signal,
      });
      const bytes = await bytesOf(response, most);
      said = {
        is: "said",
        status: response.status,
        header: (name) => response.headers.get(name),
        bytes,
        json: objectIn(bytes),
      };
    } catch {
      // It may have arrived all the same.
      stop();
    } finally {
      clearTimeout(timer);
      over.signal.removeEventListener("abort", stop);
    }
    // What was asked for another sign-in than the one that is kept by now
    // counts for nothing.
    const after = await check();
    if (after) return after;
    if (!said) return { is: "no-answer" };
    const word = `${said.status} ${said.json?.error}`;
    if (word === "401 signed-out") {
      end();
      // The keys stay. If it can't be noted, the next request finds out again.
      const noted = await change(signedOut(token)).catch(() => null);
      return { is: noted ? "signed-out" : "not-kept" };
    }
    // Other keys than the server's: `checkKeys` finds out what is true.
    if (word === "409 other-set" || word === "403 proof") end();
    return said;
  }

  const connection = { account, device, set, key, over: over.signal, end };
  asks.set(connection, ask);
  return { is: "ok", connection };
}
