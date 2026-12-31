// What an answer, or an item that can't be opened, means for a round.
import type { Refusal } from "../../core/sync/answers";
import type { End } from "../../core/sync/sending";
import { KeysError } from "../../keys/index";
import type { Unsaid } from "../account/connection";

/** What an answer means for the round, if nothing was done and it is not about
 *  one item. */
export function endOf(said: Refusal | Unsaid): End {
  switch (said.is) {
    case "too-many":
      return { is: "wait", seconds: 60 };
    case "later":
    case "today":
      return { is: "wait", seconds: said.seconds };
    case "full":
      return said;
    case "restored":
      return { is: "restored" };
    case "newer":
      // Of what is kept here: written by a newer Faden.
      return { is: "newer" };
    case "gone":
    case "lost":
    case "too-large":
    case "bad-request":
      return { is: "not-available" };
    default:
      return { is: said.is };
  }
}

/** Why something couldn't be locked or opened. */
export const whyNot = (error: unknown) => {
  const reason = error instanceof KeysError ? error.reason : "failed";
  if (reason === "newer-format") return "newer" as const;
  if (reason === "not-available" || reason === "failed")
    return "no-crypto" as const;
  return "damaged" as const;
};
