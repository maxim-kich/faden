// The waitlist's form: what a writer gives to join it, the checks it gets
// before it is sent, and what the server's answer means. The server keeps the
// same rules (POST /api/waitlist).
import type { WaitlistEntry } from "./waitlist";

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
