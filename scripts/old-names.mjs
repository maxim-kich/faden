// Faden was called Margin while it was built. For one release, the variables
// and the Mac's config file people set under the old name still work, and
// each says its new name once per check. Remove this file after that release.
// Names shared with stored writing, other checkouts or the Mac keep the old
// name for good: see tests/kept-names.test.js.
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Which notices were given, in the environment, so the processes a check
 *  starts (each chunk of browser tests) don't give them again. */
const TOLD = "FADEN_OLD_NAMES_TOLD";
function tell(key, text, env, log) {
  const told = (env[TOLD] ?? "").split(",");
  if (told.includes(key)) return;
  env[TOLD] = [...told.filter(Boolean), key].join(",");
  log(text);
}

const set = (value) => value !== undefined && value !== "";

/** FADEN_<name> from `env`, else the old MARGIN_<name> with a notice. An
 *  empty one counts as not set. */
export function fromEnv(name, env = process.env, log = console.warn) {
  const value = env[`FADEN_${name}`];
  if (set(value)) return value;
  const old = env[`MARGIN_${name}`];
  if (!set(old)) return value;
  tell(
    name,
    `MARGIN_${name} is now called FADEN_${name}: rename it. The old name stops working in a later release.`,
    env,
    log,
  );
  return old;
}

/** The Mac's config file: ~/.config/faden/mac.json, else the old
 *  ~/.config/margin/mac.json with a notice. */
export function macConfigFile(
  home = os.homedir(),
  log = console.warn,
  exists = existsSync,
  env = process.env,
) {
  const file = path.join(home, ".config", "faden", "mac.json");
  const old = path.join(home, ".config", "margin", "mac.json");
  if (exists(file) || !exists(old)) return file;
  tell(
    "mac.json",
    `Move ${old} to ${file}. The old place stops working in a later release.`,
    env,
    log,
  );
  return old;
}
