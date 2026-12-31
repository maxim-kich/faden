// Whether the app has accounts: all that every start asks of this folder.
import { desktop } from "../../desktop";
import { flagOn } from "../../flags";

/** The desktop app has none yet. */
export const accountsOn = flagOn("accounts") && !desktop;
