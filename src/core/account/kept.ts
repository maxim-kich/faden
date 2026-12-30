// What this device keeps of an account, and what may change in it. Plain
// rules: each takes what is kept and gives what is to be kept from then on,
// or a word that says why not. platform/account/store.ts runs each inside one
// transaction, so that what a rule looks at is what it changes, whatever other
// tabs do. docs/development/encryption.md says what the keys are for.

/** Of every record here. A higher number is from a newer Faden. */
const FORMAT = 1;
/** How long the code from an email works. */
export const CODE_LASTS = 10 * 60_000;

export type Session = {
  account: string;
  device: string;
  /** Null once the server has signed this device out. */
  token: string | null;
  /** As the writer typed it. */
  email: string;
  /** The key set the server named last; null while that isn't known, or if it
   *  has none. */
  set: string | null;
};
/** The keys of one set. The set's name is worked out from the key, so another
 *  key never takes the place of this one. */
export type Keys = {
  account: string;
  key: Uint8Array;
  /** The newest locked account key that the server is known to have had. */
  recovery: Uint8Array | null;
  /** One whose code the writer has saved, and the server hasn't confirmed. */
  toSend: Uint8Array | null;
  /** Whether the server ever took this set. */
  taken: boolean;
};
/** A code was asked for to sign in with. */
export type Asked = {
  attempt: string;
  email: string;
  at: number;
};
export type Kept = {
  session: Session | null;
  /** By the name of their set. */
  keys: ReadonlyMap<string, Keys>;
  asked: Asked | null;
};

// ---- As stored ----

const SESSION = "session";
const ASKED = "asked";
const KEYS = "key.";

export const isHex = (value: unknown, bytes: number): value is string =>
  typeof value === "string" &&
  value.length === bytes * 2 &&
  /^[0-9a-f]*$/.test(value);
const isBytes = (value: unknown, length: number) =>
  value instanceof Uint8Array && value.length === length;
const orNull = (value: unknown, is: boolean) => value === null || is;

const isSession = (v: Record<string, unknown>) =>
  isHex(v.account, 16) &&
  isHex(v.device, 16) &&
  orNull(v.token, isHex(v.token, 32)) &&
  typeof v.email === "string" &&
  orNull(v.set, isHex(v.set, 16));
const isKeys = (v: Record<string, unknown>) =>
  isHex(v.account, 16) &&
  isBytes(v.key, 32) &&
  orNull(v.recovery, isBytes(v.recovery, 97)) &&
  orNull(v.toSend, isBytes(v.toSend, 97)) &&
  typeof v.taken === "boolean";
const isAsked = (v: Record<string, unknown>) =>
  isHex(v.attempt, 32) &&
  typeof v.email === "string" &&
  typeof v.at === "number";

/** Reads all that is stored. `newer`: a newer Faden wrote some of it.
 *  `damaged`: some of it can't be read. Both are left as they are. */
export function readKept(
  stored: ReadonlyMap<string, unknown>,
): Kept | "newer" | "damaged" {
  const keys = new Map<string, Keys>();
  const kept: Kept = { session: null, keys, asked: null };
  let damaged = false;
  for (const [name, value] of stored) {
    const { format, ...record } = (value ?? {}) as Record<string, unknown>;
    if (typeof format === "number" && format > FORMAT) return "newer";
    const set = name.startsWith(KEYS) ? name.slice(KEYS.length) : null;
    const ok = format === FORMAT;
    if (ok && name === SESSION && isSession(record))
      kept.session = record as Session;
    else if (ok && isHex(set, 16) && isKeys(record))
      keys.set(set, record as Keys);
    else if (ok && name === ASKED && isAsked(record))
      kept.asked = record as Asked;
    else damaged = true;
  }
  return damaged ? "damaged" : kept;
}

/** The records of `kept`, by the name each is stored under. */
export function recordsOf({ session, keys, asked }: Kept) {
  const records = new Map<string, object>();
  if (session) records.set(SESSION, session);
  for (const [set, one] of keys) records.set(KEYS + set, one);
  if (asked) records.set(ASKED, asked);
  return records;
}
export const stored = (record: object) => ({ format: FORMAT, ...record });

// ---- What may change ----

/** The sign-in, or what is kept, isn't what this began with. */
type Changed = "changed";
export type Rule<No extends string = never> = (kept: Kept) => Kept | No;

const same = (a: Uint8Array | null, b: Uint8Array | null) =>
  a === b || (!!a && a.length === b?.length && a.every((x, i) => x === b[i]));
/** The number of a locked account key: four bytes after its format. */
const numberOf = (recovery: Uint8Array | null) =>
  recovery
    ? new DataView(recovery.buffer, recovery.byteOffset).getUint32(1)
    : 0;
const withKeys = (kept: Kept, set: string, keys: Keys): Kept => ({
  ...kept,
  keys: new Map(kept.keys).set(set, keys),
});

/** The keys of `set`, if `token` is the sign-in and they are its account's. */
const ownKeys = ({ session, keys }: Kept, token: string, set: string) => {
  const own = keys.get(set);
  return session?.token === token && own?.account === session.account
    ? own
    : null;
};

export const asking =
  (asked: Asked | null): Rule =>
  (kept) => ({ ...kept, asked });

/** The request that began with `asking` a record named `mine` is over: `asked`
 *  is awaited from now on. Not if the writer went back, signed out or asked
 *  again meanwhile, in whichever tab. */
export const answered =
  (mine: string, asked: Asked | null): Rule<Changed> =>
  (kept) =>
    kept.asked?.attempt === mine ? { ...kept, asked } : "changed";

/** The code that is awaited, unless it is over by now. */
export const awaited = ({ asked }: Kept, now: number) =>
  asked && now >= asked.at && now < asked.at + CODE_LASTS ? asked : null;

/** Signed in with the code of `attempt`. Refused if that isn't awaited any more,
 *  because the writer signed out or asked for another, or if another tab was
 *  first. The new token then has to be given back. */
export const signedIn =
  (
    attempt: string | null,
    { account, device, token, email }: Omit<Session, "set"> & { token: string },
  ): Rule<Changed> =>
  (kept) => {
    if (kept.session?.token || (kept.asked?.attempt ?? null) !== attempt)
      return "changed";
    return {
      ...kept,
      asked: null,
      session: { account, device, token, email, set: null },
    };
  };

/** The server says that `token` is signed out. Keys stay: this alone is never
 *  a reason to delete them. */
export const signedOut =
  (token: string): Rule =>
  (kept) =>
    kept.session?.token === token
      ? { ...kept, session: { ...kept.session, token: null } }
      : kept;

/** The server named the account's key set, or said that it has none. Keys of
 *  this account that it never took, while it has others, go: nothing was ever
 *  locked with them. */
export const serverNamed =
  (token: string, set: string | null): Rule<Changed> =>
  (kept) => {
    const { session } = kept;
    if (session?.token !== token) return "changed";
    const useless = (name: string, { account, taken }: Keys) =>
      set && name !== set && !taken && account === session.account;
    const keys = [...kept.keys].filter(([name, k]) => !useless(name, k));
    return { ...kept, session: { ...session, set }, keys: new Map(keys) };
  };

/** The first keys of an account, once the writer has saved the code that
 *  opens `toSend`. Refused if the account has keys here already. */
export const firstKeys =
  (
    token: string,
    set: string,
    key: Uint8Array,
    toSend: Uint8Array,
  ): Rule<Changed | "there"> =>
  (kept) => {
    const { session } = kept;
    if (session?.token !== token) return "changed";
    const { account } = session;
    if (
      session.set ||
      [...kept.keys.values()].some((k) => k.account === account)
    )
      return "there";
    return withKeys(kept, set, {
      account,
      key,
      recovery: null,
      toSend,
      taken: false,
    });
  };

/** Keys the server has, that came from another device or were opened with the
 *  recovery key. `recovery` was checked with `key`. */
export const keysCame =
  (
    token: string,
    set: string,
    key: Uint8Array,
    recovery: Uint8Array,
  ): Rule<Changed> =>
  (kept) => {
    const { session } = kept;
    if (session?.token !== token) return "changed";
    const now: Kept = { ...kept, session: { ...session, set } };
    if (kept.keys.has(set)) return serverHas(token, set, recovery)(now);
    const { account } = session;
    const taken = true;
    return withKeys(now, set, { account, key, recovery, toSend: null, taken });
  };

/** A new recovery key, once the writer has saved its code. Refused while
 *  another waits to be sent: its code was called saved too. */
export const newRecovery =
  (token: string, set: string, toSend: Uint8Array): Rule<Changed | "waiting"> =>
  (kept) => {
    const keys = ownKeys(kept, token, set);
    if (!keys) return "changed";
    if (keys.toSend && !same(keys.toSend, toSend)) return "waiting";
    return withKeys(kept, set, { ...keys, toSend });
  };

/** The server has `recovery`, which was checked with the key of `set`: it took
 *  what was sent, or has another. An older one than is known here changes
 *  nothing but that. Of two with one number the server's stands. An answer that
 *  comes after a sign-out counts for nothing: what waits is sent again later,
 *  and the server takes the same bytes twice. */
export const serverHas =
  (token: string, set: string, recovery: Uint8Array): Rule<Changed> =>
  (kept) => {
    const keys = ownKeys(kept, token, set);
    if (!keys) return "changed";
    const number = numberOf(recovery);
    return withKeys(kept, set, {
      ...keys,
      taken: true,
      recovery: number < numberOf(keys.recovery) ? keys.recovery : recovery,
      toSend: number < numberOf(keys.toSend) ? keys.toSend : null,
    });
  };

/** What the server gets if it has nothing, or something older. */
export const toServer = (keys: Keys) => keys.toSend ?? keys.recovery;
