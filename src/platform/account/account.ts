// Signing in and out, the account and its devices, and deleting it: one
// function for each press. Not used by the app yet.
import {
  deviceName,
  readDevices,
  type Device,
  type Problem,
} from "../../core/account/answers";
import {
  answered,
  asking,
  awaited,
  isHex,
  serverNamed,
  signedIn,
  type Asked,
  type Rule,
} from "../../core/account/kept";
import { toHex } from "../../keys/index";
import { ask, askSignedIn, look } from "./requests";
import { change, forgetAll } from "./store";

type Done<More = object> = ({ is: "ok" } & More) | Problem;
const notOurs: Problem = { is: "not-available" };

/** Changes what is kept, or says why it can't be. */
const keep = <No extends "changed" = never>(rule: Rule<No>): Promise<Done> =>
  change(rule).then(
    (kept): Done => (typeof kept === "string" ? { is: kept } : { is: "ok" }),
    () => ({ is: "not-kept" }),
  );

/** Asks for a code by email. `ok` says only that the server took it: an email
 *  comes only if the address has an account or an invitation, and that isn't
 *  told. If there is no answer, only the writer asks again: codes are counted. */
export async function askForCode(
  email: string,
  now = Date.now(),
): Promise<Done> {
  // Kept first, under a name of its own: a code is wasted where nothing can be
  // kept, and a late answer finds out whether it is still the one awaited.
  const mine = toHex(crypto.getRandomValues(new Uint8Array(32)));
  let before: Asked | null = null;
  const begun = await keep((kept) => {
    before = kept.asked;
    return asking({ attempt: mine, email, at: now })(kept);
  });
  if (begun.is !== "ok") return begun;
  const answer = await ask("POST", "/code", { body: { email } });
  const attempt = answer.is === "ok" && answer.body.attempt;
  if (isHex(attempt, 32))
    return keep(answered(mine, { attempt, email, at: now }));
  // A code from before still works.
  await keep(answered(mine, before));
  return answer.is === "ok" ? notOurs : answer;
}

/** Signs in with the code from the email. After `no-answer` the same code may
 *  be entered again; `code-over` then probably means that it had worked, and
 *  a new code is needed. */
export async function enterCode(code: string, now = Date.now()): Promise<Done> {
  const before = await look();
  if (before.is !== "ok") return before;
  if (before.kept.session?.token) return { is: "changed" };
  const asked = awaited(before.kept, now);
  if (!asked) return { is: "code-over" };
  const { attempt, email } = asked;
  const name = deviceName(navigator.userAgent, navigator.maxTouchPoints);
  const answer = await ask("POST", "/sign-in", {
    body: { attempt, email, code, name },
  });
  if (answer.is !== "ok") return answer;
  const { token, account, device } = answer.body;
  if (!isHex(token, 32) || !isHex(account, 16) || !isHex(device, 16))
    return notOurs;
  const kept = await keep(signedIn(attempt, { account, device, token, email }));
  // Signed out meanwhile, another tab was first, or it couldn't be stored:
  // nobody will have this token, so the account's list shouldn't have the device.
  if (kept.is !== "ok") await ask("DELETE", "/devices/this", { token });
  return kept;
}

/** The writer goes back from the code to the address. */
export const forgetCode = () => keep(asking(null));

/** Asks the server about the account, and notes which keys it has. */
export async function readAccount(): Promise<
  Done<{ keys: { set: string; recovery: string } | null }>
> {
  const answer = await askSignedIn("GET", "");
  if (answer.is !== "ok") return answer;
  const keys = answer.body.keys as { set: unknown; recovery: unknown } | null;
  if (keys === null) {
    const noted = await keep(serverNamed(answer.token, null));
    return noted.is === "ok" ? { is: "ok", keys } : noted;
  }
  const { set, recovery } = keys ?? {};
  if (!isHex(set, 16) || !isHex(recovery, 97)) return notOurs;
  const noted = await keep(serverNamed(answer.token, set));
  return noted.is === "ok" ? { is: "ok", keys: { set, recovery } } : noted;
}

export async function listDevices(): Promise<Done<{ devices: Device[] }>> {
  const answer = await askSignedIn("GET", "/devices");
  if (answer.is !== "ok") return answer;
  const devices = readDevices(answer.body.devices);
  return devices ? { is: "ok", devices } : notOurs;
}

/** Signs out another device. For this one there is `signOut`. */
export async function signOutDevice(id: string): Promise<Done> {
  const answer = await askSignedIn("DELETE", `/devices/${id}`);
  return answer.is === "ok" ? { is: "ok" } : answer;
}

/**
 * Signs this device out, or forgets what is left of an account on it. All its
 * keys go, so the writer has to be told before: what was synced can then only
 * be opened with the recovery key, or on a device that was already added.
 *
 * It goes here first. `told`: whether the server knows. If not, nobody has the
 * token any more, and the device only stays in the account's list.
 */
export async function signOut(): Promise<Done<{ told: boolean }>> {
  let token;
  try {
    const before = await forgetAll();
    token = typeof before === "object" && before.session?.token;
  } catch {
    return { is: "not-kept" };
  }
  if (!token) return { is: "ok", told: false };
  const { is } = await ask("DELETE", "/devices/this", { token });
  return { is: "ok", told: is === "ok" || is === "signed-out" };
}

/** Asks for the code to delete the account with. The attempt is for
 *  `deleteAccount`, and isn't kept: once the page is closed, it takes a new
 *  code. */
export async function askToDelete(): Promise<Done<{ attempt: string }>> {
  const answer = await askSignedIn("POST", "/delete-code", {});
  if (answer.is !== "ok") return answer;
  const { attempt } = answer.body;
  return isHex(attempt, 32) ? { is: "ok", attempt } : notOurs;
}

/** Deletes the account. The writing on this device stays. After `no-answer` or
 *  `not-available` it may be deleted or not: `signed-out` at the next try can
 *  mean that it is, and an email says so. Keys go only once it is certain, and
 *  not if another account was signed in meanwhile. */
export async function deleteAccount(
  attempt: string,
  code: string,
): Promise<Done> {
  const answer = await askSignedIn("POST", "/delete", { attempt, code });
  if (answer.is !== "ok") return answer;
  return forgetAll(answer.account).then(
    () => ({ is: "ok" }),
    () => ({ is: "not-kept" }),
  );
}
