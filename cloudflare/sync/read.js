// Reading what the server has: what is new since a place in the list, and
// one item.
import { answer, HEADERS, refuse } from "../account/answers.js";
import { itemOf, PAGE, SQL } from "./check.js";
import { SPACE } from "./limits.js";
import { fileOf } from "./save.js";

/** GET /api/sync/changes?after={seq}. An item that is saved while a device
 *  reads moves to the end: it may come twice, and is never missed. */
export async function changes({ env, given }, { site, device }) {
  // Only now, after all limits: a page is the most any request reads.
  const { results: rows } = await env.ACCOUNTS.prepare(SQL.changes)
    .bind(device.id, given.after)
    .all();
  const page = rows.slice(0, PAGE);
  return answer({
    restored: site[0].restored,
    changes: page.map((row) => ({ ...itemOf(row), seq: row.seq })),
    next: page.at(-1)?.seq ?? given.after,
    more: rows.length > PAGE,
    used: device.used,
    limit: SPACE,
  });
}

const bytesOf = (hex) =>
  Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));

/** GET /api/sync/items/{id}: the newest version, as locked bytes. */
export async function item({ env }, { device, rows: [row] }) {
  if (!row) refuse(404, "not-found");
  const { id, version, state, key, save, locked } = row;
  let body = null;
  if (state === "deleted") body = bytesOf(locked);
  if (state === "there") {
    const file = await env.FILES.get(fileOf(device.id, id, save));
    // The bucket says clearly that it has no such file. Anything else that
    // goes wrong with it throws, and is no reason to send the file anew.
    if (!file) refuse(404, "lost", { version });
    body = file.body;
  }
  return new Response(body, {
    headers: {
      ...HEADERS,
      // Cloudflare may not pack or change it on the way.
      "Cache-Control": "no-store, no-transform",
      "Content-Type": "application/octet-stream",
      "Faden-Version": String(version),
      "Faden-State": state,
      "Faden-Key": key,
    },
  });
}
