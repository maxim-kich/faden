// Asking the account server. Every call gives an answer and none throws, and
// none is made again by itself. No address, code, token or key goes into an
// error or a log.
import {
  readAnswer,
  type Answer,
  type Problem,
} from "../../core/account/answers";
import { signedOut } from "../../core/account/kept";
import { change, readStore } from "./store";

/** The web app asks its own server. The desktop app has no accounts yet. */
const ROOT = "/api/account";
const LONGEST = 20_000;

/** One request. `path` comes after /api/account. */
export async function ask(
  method: string,
  path: string,
  {
    body,
    token,
    keepalive,
  }: {
    body?: object;
    token?: string;
    /** It arrives although the page is being left. */
    keepalive?: boolean;
  } = {},
): Promise<Answer> {
  const over = new AbortController();
  const timer = setTimeout(() => over.abort(), LONGEST);
  try {
    const response = await fetch(ROOT + path, {
      method,
      headers: {
        ...(body && { "Content-Type": "application/json" }),
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      ...(body && { body: JSON.stringify(body) }),
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      ...(keepalive && { keepalive }),
      signal: over.signal,
    });
    const text = await response.text();
    let said: unknown;
    try {
      said = JSON.parse(text);
    } catch {
      // Not our server's: `readAnswer` says so.
    }
    return readAnswer(response.status, said);
  } catch {
    return { is: "no-answer" };
  } finally {
    clearTimeout(timer);
  }
}

/** What is kept here, or why it can't be read. */
export const look = () =>
  readStore().then(
    (kept) =>
      typeof kept === "string" ? { is: kept } : { is: "ok" as const, kept },
    () => ({ is: "not-kept" as const }),
  );

/** What an answer to a request with `token` counts for by now. One that comes
 *  once another sign-in is kept is `changed`, whatever it says. If the server
 *  says that this one is signed out, that is noted. */
export async function answerFor(
  token: string,
  answer: Answer,
): Promise<Answer | Problem> {
  const after = await look();
  if (after.is !== "ok") return after;
  if (after.kept.session?.token !== token) return { is: "changed" };
  if (answer.is === "signed-out") {
    // Not stored: signing in again would be refused beside the old token. The
    // next request finds out again.
    const noted = await change(signedOut(token)).catch(() => null);
    if (!noted) return { is: "not-kept" };
  }
  return answer;
}

/**
 * One request of the signed-in device, with the token as it is kept now, and
 * what its answer counts for (`answerFor`). With `only`, nothing is sent for
 * another sign-in: what goes to one account may never reach another.
 */
export async function askSignedIn(
  method: string,
  path: string,
  body?: object,
  only?: string,
): Promise<
  (Extract<Answer, { is: "ok" }> & { token: string; account: string }) | Problem
> {
  const before = await look();
  if (before.is !== "ok") return before;
  const { token, account } = before.kept.session ?? {};
  if (only && token !== only) return { is: "changed" };
  if (!token || !account) return { is: "signed-out" };
  const answer = await answerFor(
    token,
    await ask(method, path, { body, token }),
  );
  return answer.is === "ok" ? { ...answer, token, account } : answer;
}
