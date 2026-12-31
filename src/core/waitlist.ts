// The waitlist for accounts and sync: what a writer gives to join it, the
// checks it gets before it is sent, and what the server's answer means.
// The server keeps the same rules (POST /api/waitlist).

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

/** What the form sends. `website` is a field people never see and leave
 *  empty; a bot that fills it is answered as if added, and nothing is kept. */
export type WaitlistForm = Omit<WaitlistEntry, "key" | "status"> & {
  website: string;
};

export const NAME_MAX = 100;
export const EMAIL_MAX = 254;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The form as it is sent: names and email trimmed, the email in lower
 *  case, as the server compares it. */
export function tidyForm(form: WaitlistForm): WaitlistForm {
  return {
    firstName: form.firstName.trim(),
    lastName: form.lastName.trim(),
    email: form.email.trim().toLowerCase(),
    website: form.website,
  };
}

/** What is wrong with a trimmed email address, in the writer's words, or
 *  null. */
export function emailProblem(email: string): string | null {
  if (!email) return "Add your email address.";
  if (email.length > EMAIL_MAX || !EMAIL_SHAPE.test(email))
    return "That email address doesn’t look complete.";
  return null;
}

/** What is wrong with a tidied form, in the writer's words, or null. */
export function formProblem(form: WaitlistEntry): string | null {
  if (!form.firstName) return "Add your first name.";
  if (!form.lastName) return "Add your last name.";
  if (form.firstName.length > NAME_MAX || form.lastName.length > NAME_MAX)
    return `A name can be at most ${NAME_MAX} characters.`;
  return emailProblem(form.email);
}

export type WaitlistAnswer =
  | { kind: "added" }
  /** Added, but the email with the link goes out later. */
  | { kind: "later" }
  /** Still unconfirmed, and an email went out less than a day ago: no new
   *  one is sent. */
  | { kind: "sent-recently" }
  | { kind: "already" }
  | { kind: "problem"; message: string };

export const OFFLINE =
  "Faden couldn’t reach the waitlist. Check your connection, then try again.";

/** What the server's answer means for the writer. */
export function readAnswer(status: number, body: unknown): WaitlistAnswer {
  const said =
    body && typeof body === "object" && "status" in body
      ? (body as { status: unknown }).status
      : undefined;
  if (status === 201 && said === "added")
    return {
      kind: (body as { email?: unknown }).email === "later" ? "later" : "added",
    };
  if (status === 200 && said === "already") return { kind: "already" };
  if (status === 200 && said === "sent-recently")
    return { kind: "sent-recently" };
  const message =
    status === 400
      ? "The waitlist didn’t accept that. Check your name and email, then try again."
      : status === 429
        ? "Too many tries just now. Wait a minute, then try again."
        : status === 503
          ? "The waitlist isn’t open just now. Try again later."
          : "The waitlist didn’t answer as expected. Try again later.";
  return { kind: "problem", message };
}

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

export const fullName = (entry: WaitlistEntry) =>
  `${entry.firstName} ${entry.lastName}`.trim();

/** Up to two letters for the round avatar: the first of each name. */
export function initials(entry: WaitlistEntry) {
  const first = (name: string) => [...name.trim()][0] ?? "";
  return (first(entry.firstName) + first(entry.lastName)).toUpperCase();
}
