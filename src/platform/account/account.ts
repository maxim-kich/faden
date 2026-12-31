// Signing in and out, the account and its devices, and deleting it: one
// function for each press. Its keys are in keys.ts.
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
  signedIn,
  type Asked,
  type Rule,
} from "../../core/account/kept";
import { toHex } from "../../keys/index";
import { answerFor, ask, askSignedIn, look } from "./requests";
import { change, forgetAll, forgetDamagedSignIn } from "./store";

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
  const begin = () =>
    keep((kept) => {
      before = kept.asked;
      return asking({ attempt: mine, email, at: now })(kept);
    });
  let begun = await begin();
  if (begun.is === "damaged") {
    const left = await forgetDamagedSignIn().catch(() => null);
    if (left) begun = await begin();
    if (left?.token) void ask("DELETE", "/devices/this", { token: left.token });
  }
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
 *  a new code is needed. With `only`, nothing is sent for another attempt, which
 *  may be another tab's and for another address: `changed`. */
export async function enterCode(
  code: string,
  now = Date.now(),
  only?: string,
): Promise<Done> {
  const before = await look();
  if (before.is !== "ok") return before;
  if (before.kept.session?.token) return { is: "changed" };
  const asked = awaited(before.kept, now);
  if (only && before.kept.asked && before.kept.asked.attempt !== only)
    return { is: "changed" };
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

/** The writer goes back from the code to the address. With `only`, another
 *  attempt than that one stays: `changed`. */
export const forgetCode = (only?: string) =>
  keep(only ? answered(only, null) : asking(null));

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
 * It goes here first. `told`: whether the server knows, or has nothing to be
 * told. If not, nobody has the token any more, and the device only stays in the
 * account's list.
 */
export async function signOut(): Promise<Done<{ told: boolean }>> {
  const before = await forgetAll().catch(() => null);
  if (!before) return { is: "not-kept" };
  const { token, sure } = before;
  if (!token) return { is: "ok", told: sure };
  const { is } = await ask("DELETE", "/devices/this", { token });
  return { is: "ok", told: is === "ok" || is === "signed-out" };
}

/**
 * Deletes the account, once the writer said yes. The writing on this device
 * stays; the keys go once it is certain that the account is deleted, and not if
 * another one was signed in meanwhile.
 *
 * `ok`: it is deleted, now or before. After `no-answer` or `not-available` it
 * may be. The same call then finds out, also once this device isn't signed in
 * any more: the server knows for 31 days which accounts were deleted.
 * `signed-out`: it doesn't know of a deletion, and from here nothing can be
 * deleted without signing in again.
 */
export async function deleteAccount(): Promise<Done> {
  const before = await look();
  if (before.is !== "ok") return before;
  const { account, token } = before.kept.session ?? {};
  if (!account) return { is: "signed-out" };
  const answer = await ask("POST", "/delete", {
    body: { account },
    ...(token && { token }),
  });
  // Deleted is deleted: also if another request heard of it first, and noted
  // that this device isn't signed in.
  if (answer.is !== "ok") {
    const now = token ? await answerFor(token, answer) : answer;
    return now.is === "ok" ? notOurs : now;
  }
  return forgetAll(account).then(
    () => ({ is: "ok" }),
    () => ({ is: "not-kept" }),
  );
}
