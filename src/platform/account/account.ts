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
  type Kept,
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

/** Signs out another device. For this one there is `signOut`. `here`: the
 *  sign-in whose list it was in, and no other. */
export async function signOutDevice(id: string, here?: string): Promise<Done> {
  const now = await look();
  if (now.is !== "ok") return now;
  const { session } = now.kept;
  if (here && session?.device !== here) return { is: "changed" };
  const only = session?.token ?? undefined;
  const answer = await askSignedIn("DELETE", `/devices/${id}`, undefined, only);
  return answer.is === "ok" ? { is: "ok" } : answer;
}

/**
 * Signs this device out, or forgets what is left of an account on it. All the
 * keys of that account go, so the writer has to be told before: what was synced
 * can then only be opened with the recovery key, or on a device that was
 * already added.
 *
 * It goes here first. `told`: whether the server knows, or has nothing to be
 * told. If not, nobody has the token any more, and the device only stays in the
 * account's list.
 *
 * With `here`, only that sign-in goes: `changed` if there is another by now.
 * `waits`: another tab is in the way, perhaps for long. It goes all the same,
 * and the server is told already.
 */
export async function signOut(
  here?: string,
  waits?: () => void,
): Promise<Done<{ told: boolean }>> {
  type Left = { token: string | null; sure: boolean };
  const tell = async ({ token, sure }: Left) => {
    if (!token) return sure;
    const { is } = await ask("DELETE", "/devices/this", { token });
    return is === "ok" || is === "signed-out";
  };
  let telling = null as Promise<boolean> | null;
  const left = await forgetAll(undefined, {
    device: here,
    waits(left) {
      telling = tell(left);
      waits?.();
    },
  }).catch(() => null);
  if (!left) return { is: "not-kept" };
  if (left.kept) return { is: "changed" };
  return { is: "ok", told: await (telling ?? tell(left)) };
}

/**
 * Deletes the account, once the writer said yes. The writing on this device
 * stays; the keys go once it is certain that the account is deleted, and not if
 * another one was signed in meanwhile.
 *
 * `ok`: it is deleted, now or before. After `no-answer` or `not-available` it
 * may be. The same call then finds out, also once this device isn't signed in
 * any more: the server knows for 31 days which accounts were deleted.
 * `signed-out`: it knows of no deletion, and from here nothing can be deleted
 * without signing in again.
 * `not-removed`: it is deleted, but the keys can't be removed here. `remove`
 * tries only that again.
 * `changed`: `here` isn't the sign-in any more, and the account of no other is
 * deleted.
 *
 * `first` goes before the keys: what else lies here of the account, sync's
 * notes. They hold words of the writer, and only the keys say whose they are.
 * And once more after them: sync may have begun in between, by an answer from
 * before the deletion.
 */
export async function deleteAccount(
  first: (account: string, keys: Kept["keys"]) => Promise<void>,
  here?: string,
): Promise<Done | { is: "not-removed"; remove: () => Promise<boolean> }> {
  const before = await look();
  if (before.is !== "ok") return before;
  const { account, token, device } = before.kept.session ?? {};
  if (here !== undefined && device !== here) return { is: "changed" };
  if (!account) return { is: "signed-out" };
  const answer = await ask("POST", "/delete", {
    body: { account },
    ...(token && { token }),
  });
  // Deleted is deleted: also if another request heard of it first, and noted
  // that this device isn't signed in.
  if (answer.is !== "ok") {
    const now = token ? await answerFor(token, answer) : answer;
    // Not `not-kept`: that means that nothing was asked.
    return now.is === "changed" ? now : answer;
  }
  const remove = async () => {
    try {
      const now = await look();
      const keys: Kept["keys"] = now.is === "ok" ? now.kept.keys : new Map();
      await first(account, keys);
      await forgetAll(account);
      await first(account, keys);
      return true;
    } catch {
      return false;
    }
  };
  return (await remove()) ? { is: "ok" } : { is: "not-removed", remove };
}
