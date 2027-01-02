// Who signed in here, and whether a code is awaited. Asks nothing, and loads
// without the keys and their cryptography.
import type { Problem } from "../../core/account/answers";
import {
  awaited,
  inUse,
  numberOf,
  type Asked,
  type Name,
  type Notice,
} from "../../core/account/kept";
import { look } from "./requests";
import { emailHere } from "./store";

export type Who = {
  email: string;
  /** The writer's, where it is known. */
  name?: Name;
  /** Another one with each sign-in. */
  device: string;
  /** The server has ended it since. */
  signedOut: boolean;
  /** A recovery key whose code the writer has saved, and the server hasn't
   *  confirmed: the account's first, or a new one. */
  waiting: "first" | "new" | null;
  /** Which recovery key waits, and which one counts as far as this device
   *  knows. Only to be compared. */
  waits?: string;
  counts?: string;
  /** The number of the one that counts. */
  number?: number;
  /** What the writer has to be told about the recovery key. */
  notice: Notice | null;
  /** Changes with the sign-in and its keys, and with nothing else. */
  state: string;
  /** What is kept here is a newer Faden's: this one may do nothing with it. */
  newer?: true;
};
/** Who signed in here, or null, and the code that is awaited. With `newer`, the
 *  address, if it is where this Faden keeps it. */
export async function whoIsHere(
  now = Date.now(),
): Promise<
  | { is: "ok"; who: Who | null; awaited: Asked | null }
  | (Problem & { email?: string })
> {
  const found = await look();
  if (found.is === "newer") return { is: "newer", email: await emailHere() };
  if (found.is !== "ok") return found;
  const { session } = found.kept;
  const [set, keys] = inUse(found.kept) ?? [];
  const waiting = keys?.toSend ? (keys.taken ? "new" : "first") : null;
  const counts = (keys?.taken && keys.recovery) || undefined;
  return {
    is: "ok",
    who: session && {
      email: session.email,
      name: session.name,
      device: session.device,
      signedOut: !session.token,
      waiting,
      waits: keys?.toSend?.join(),
      counts: counts?.join(),
      number: counts && numberOf(counts),
      notice: session.notice,
      state: [
        session.device,
        !!session.token,
        set,
        keys?.taken,
        waiting,
      ].join(),
    },
    awaited: awaited(found.kept, now),
  };
}
