// Who joined the waitlist for accounts and sync, for the account button.
// Joining it is in waitlistForm.ts, which loads with its window.

/** Who joined: kept on this device once the server has them. */
export type WaitlistEntry = {
  firstName: string;
  lastName: string;
  email: string;
  /** The random key sent with the join, to ask whether the email was
   *  confirmed (GET /api/waitlist/status). Entries from before it have
   *  none, and are never asked about. */
  key?: string;
  /** What the server said: confirmed, or that it has no entry for the key
   *  (deleted after 7 days unconfirmed, or the key replaced by newer joins).
   *  Without it, the email is still to be confirmed. */
  status?: WaitlistStatus;
};

export type WaitlistStatus = "confirmed" | "not-found";

/** What the server's answer to "is it confirmed?" means: a status to keep,
 *  "pending" (keep asking), or null when it said nothing clear (offline, an
 *  error, an older server), which changes nothing. */
export function readStatus(
  status: number,
  body: unknown,
): WaitlistStatus | "pending" | null {
  const said =
    body && typeof body === "object" && "status" in body
      ? (body as { status: unknown }).status
      : undefined;
  if (status === 200 && said === "confirmed") return "confirmed";
  if (status === 200 && said === "pending") return "pending";
  if (status === 404 && said === "not-found") return "not-found";
  return null;
}

/** A stored entry, if it is one; anything else counts as not joined. */
export function readEntry(value: unknown): WaitlistEntry | null {
  if (!value || typeof value !== "object") return null;
  const { firstName, lastName, email, key, status } = value as Record<
    string,
    unknown
  >;
  if (
    typeof firstName !== "string" ||
    typeof lastName !== "string" ||
    typeof email !== "string" ||
    !firstName ||
    !email
  )
    return null;
  return {
    firstName,
    lastName,
    email,
    ...(typeof key === "string" && key ? { key } : {}),
    ...(status === "confirmed" || status === "not-found" ? { status } : {}),
  };
}

export type FullName = Pick<WaitlistEntry, "firstName" | "lastName">;

export const fullName = (entry: FullName) =>
  `${entry.firstName} ${entry.lastName}`.trim();

/** Up to two letters for the round avatar: the first of each name. */
export function initials(entry: FullName) {
  const first = (name: string) => [...name.trim()][0] ?? "";
  return (first(entry.firstName) + first(entry.lastName)).toUpperCase();
}
