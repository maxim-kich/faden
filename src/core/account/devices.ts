// How the account's devices are told to the writer.
import type { Device } from "./answers";

const DAY = 86_400_000;
/** From then on a device may be one the writer no longer has. */
const LONG = 30;

/** When a device was last seen. The server counts whole days, in UTC. */
export function lastSeen(device: Device, now = Date.now()) {
  if (device.this) return "This device";
  const days = Math.floor(now / DAY) - device.seenDay;
  if (days <= 0) return "Seen today";
  if (days === 1) return "Seen yesterday";
  const day = new Date(device.seenDay * DAY).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: days > 300 ? "numeric" : undefined,
    timeZone: "UTC",
  });
  return days > LONG ? `Not seen since ${day}` : `Seen on ${day}`;
}

/** This device first, then the one seen last. */
export const inOrder = (devices: Device[]) =>
  [...devices].sort(
    (a, b) => +b.this - +a.this || b.seenDay - a.seenDay || b.added - a.added,
  );
