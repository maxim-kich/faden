// Who signed in here, and whether a code is awaited. Asks nothing, and loads
// without the keys and their cryptography.
import type { Problem } from "../../core/account/answers";
import { awaited, type Asked } from "../../core/account/kept";
import { look } from "./requests";

/** `signedOut`: the server has ended it since. */
export type Who = { email: string; signedOut: boolean };
/** Who signed in here, or null, and the code that is awaited. */
export async function whoIsHere(
  now = Date.now(),
): Promise<{ is: "ok"; who: Who | null; awaited: Asked | null } | Problem> {
  const found = await look();
  if (found.is !== "ok") return found;
  const { session } = found.kept;
  return {
    is: "ok",
    who: session && { email: session.email, signedOut: !session.token },
    awaited: awaited(found.kept, now),
  };
}
