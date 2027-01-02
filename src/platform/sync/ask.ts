// Asks what is new without a round (round.ts): most times there is nothing, and
// then one small record is read here, nothing is stored, and the server is asked
// once. It changes nothing, so it needs no lock and no turn of its own.
import type { End } from "../../core/sync/sending";
import { connection } from "../account/connection";
import { endOf } from "./ends";
import { openAbout } from "./notes";
import { askChanges } from "./requests";
import type { Memory } from "./round";

/** Null: there is something new, or something else to do. A round finds out
 *  what. Never throws. */
export async function askOnly({
  notes,
  unanswered,
}: Memory): Promise<End | null> {
  if (!notes || unanswered) return null;
  const { set, about, progress } = notes;
  if (!about.started || about.joins || progress.expecting) return null;
  const got = await connection().catch(() => null);
  if (got?.is !== "ok") return null;
  const by = got.connection;
  try {
    const now = by.set === set && (await openAbout(set));
    if (typeof now !== "object" || !now.on || now.account !== by.account)
      return null;
    // Another tab went on from them, or the writer answered something.
    if (now.counter !== about.counter) return null;
    const page = await askChanges(by, progress.cursor, progress.restored);
    if (page.is === "ok")
      return page.changes.length || page.more ? null : { is: "done" };
    const end = endOf(page);
    return /^(no-answer|not-available|wait)$/.test(end.is) ? end : null;
  } catch {
    return null;
  } finally {
    by.end();
  }
}
