// The waitlist for accounts and sync: what a writer gives to join it, the
// checks it gets before it is sent, and what the server's answer means.
// The server keeps the same rules (POST /api/waitlist).

/** Who joined: kept on this device once the server has them. */
export type WaitlistEntry = {
  firstName: string;
  lastName: string;
  email: string;
};

/** What the form sends. `website` is a field people never see and leave
 *  empty; a bot that fills it is answered as if added, and nothing is kept. */
export type WaitlistForm = WaitlistEntry & { website: string };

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

/** What is wrong with a tidied form, in the writer's words, or null. */
export function formProblem(form: WaitlistEntry): string | null {
  if (!form.firstName) return "Add your first name.";
  if (!form.lastName) return "Add your last name.";
  if (form.firstName.length > NAME_MAX || form.lastName.length > NAME_MAX)
    return `A name can be at most ${NAME_MAX} characters.`;
  if (!form.email) return "Add your email address.";
  if (form.email.length > EMAIL_MAX || !EMAIL_SHAPE.test(form.email))
    return "That email address doesn’t look complete.";
  return null;
}

export type WaitlistAnswer =
  | { kind: "added" }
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
  if (status === 201 && said === "added") return { kind: "added" };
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

/** A stored entry, if it is one; anything else counts as not joined. */
export function readEntry(value: unknown): WaitlistEntry | null {
  if (!value || typeof value !== "object") return null;
  const { firstName, lastName, email } = value as Record<string, unknown>;
  return typeof firstName === "string" &&
    typeof lastName === "string" &&
    typeof email === "string" &&
    firstName &&
    email
    ? { firstName, lastName, email }
    : null;
}

export const fullName = (entry: WaitlistEntry) =>
  `${entry.firstName} ${entry.lastName}`.trim();

/** Up to two letters for the round avatar: the first of each name. */
export function initials(entry: WaitlistEntry) {
  const first = (name: string) => [...name.trim()][0] ?? "";
  return (first(entry.firstName) + first(entry.lastName)).toUpperCase();
}
