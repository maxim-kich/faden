// Reading what a request brings. Each answers null for what it doesn't take.

const encoder = new TextEncoder();
const LOCAL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DOMAIN =
  /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])$/;

/**
 * An email address in the one form that is kept, compared and written to:
 * trimmed, in small letters, the domain as its `xn--` form. Mail never goes
 * to what was typed, only to this. Before the @ only ordinary ASCII is taken,
 * and that is checked before letters are made small: some others turn into
 * ASCII ones by that.
 */
export function addressOf(value) {
  if (typeof value !== "string" || value.length > 254) return null;
  const typed = value.trim();
  const at = typed.lastIndexOf("@");
  if (at < 1 || at > 64) return null;
  const before = typed.slice(0, at);
  if (!/^[!-~]+$/.test(before)) return null;
  const local = before.toLowerCase();
  const asTyped = typed.slice(at + 1);
  // What would make it more than a domain, once it is read as an address.
  if (!asTyped || /[\s/\\:?#@%[\]<>"]/.test(asTyped)) return null;
  let domain;
  try {
    domain = new URL(`http://${asTyped}/`).hostname;
  } catch {
    return null;
  }
  const address = `${local}@${domain}`;
  return LOCAL.test(local) && DOMAIN.test(domain) && address.length <= 254
    ? address
    : null;
}

/** An invitation as it was typed: small letters, spaces and hyphens are
 *  fine, O is 0, I and L are 1. */
export function invitationOf(value) {
  if (typeof value !== "string" || value.length > 40) return null;
  const code = value
    .replace(/[\s\u00ad\u2010-\u2015\u2212-]/g, "")
    .replace(/[a-z]/g, (letter) => letter.toUpperCase())
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  return /^[0-9A-HJKMNP-TV-Z]{8}$/.test(code) ? code : null;
}

/** A sign-in code as it was typed. */
export function codeOf(value) {
  if (typeof value !== "string" || value.length > 40) return null;
  const code = value.replace(/[\s-]/g, "");
  return /^[0-9]{8}$/.test(code) ? code : null;
}

/** What a device calls itself: 1 to 200 bytes on one line, with
 *  something to see, and without the characters that turn the direction of the
 *  text around them. */
export function deviceNameOf(value) {
  if (typeof value !== "string" || !value.isWellFormed()) return null;
  const name = value.trim();
  const bytes = encoder.encode(name).length;
  if (!/[^\p{Z}\p{C}\p{Default_Ignorable_Code_Point}\u2800]/u.test(name))
    return null;
  return bytes >= 1 &&
    bytes <= 200 &&
    !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name)
    ? name
    : null;
}

export const hexOf = (value, bytes) =>
  typeof value === "string" &&
  value.length === bytes * 2 &&
  /^[0-9a-f]+$/.test(value)
    ? value
    : null;

/**
 * The network a request comes from: { near, wide }. An IPv4 address is whole
 * and has no `wide`. One IPv6 connection usually has 2^64 addresses to
 * itself, so of those only the first 64 bits count, and the first 48 as
 * `wide`.
 */
export function networkOf(request) {
  const address = request.headers.get("CF-Connecting-IP") ?? "";
  if (!address.includes(":")) return { near: address || "unknown", wide: null };
  let written;
  try {
    // One spelling for each address.
    written = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return { near: "unknown", wide: null };
  }
  const [head, tail] = written.split("::");
  const start = head ? head.split(":") : [];
  const end = tail ? tail.split(":") : [];
  const groups = [
    ...start,
    ...Array(8 - start.length - end.length).fill("0"),
    ...end,
  ];
  // An IPv4 address written as an IPv6 one.
  if (groups.slice(0, 6).join() === "0,0,0,0,0,ffff") {
    const n = groups.slice(6).map((g) => parseInt(g, 16));
    return {
      near: n.flatMap((g) => [g >> 8, g & 255]).join("."),
      wide: null,
    };
  }
  return {
    near: `${groups.slice(0, 4).join(":")}/64`,
    wide: `${groups.slice(0, 3).join(":")}/48`,
  };
}
