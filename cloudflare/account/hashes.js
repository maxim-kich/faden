// Random values, and the hashes the database keeps instead of them.
//
// What is short or could be guessed (codes, invitations, addresses) is
// hashed with the Worker's secret, so that the database alone doesn't give it
// away. A token is 32 random bytes, which nobody can guess: plain SHA-256 is
// enough, and a new secret signs nobody out.

const encoder = new TextEncoder();
const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

export const randomHex = (length) =>
  hex(crypto.getRandomValues(new Uint8Array(length)));

/** A sign-in code: 8 digits, each code equally likely. */
export function randomCode() {
  // Numbers past the last whole hundred million would make some codes a
  // little likelier.
  const most = 42 * 100_000_000;
  for (;;) {
    const [n] = crypto.getRandomValues(new Uint32Array(1));
    if (n < most) return String(n % 100_000_000).padStart(8, "0");
  }
}

const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** An invitation: 8 characters, without I, L, O and U. */
export const randomInvitation = () =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(8)),
    (b) => LETTERS[b % 32],
  ).join("");

export const sha256 = async (text) =>
  hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));

/** The hash of `parts` with the Worker's secret. `label` keeps the hashes of
 *  different things apart. */
export async function keyedHash(env, label, ...parts) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(env.ACCOUNT_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  // As JSON, no two lists of parts give the same text.
  const text = JSON.stringify([`faden/${label}/1`, ...parts]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(text)));
}
