// The address of an "other service" in Settings → AI: one that speaks the
// OpenAI API, elsewhere or on the writer's own computer. Read here, the same
// way wherever it is used, so the key and the text only ever go where the
// writer said. Small on purpose: the proofread buttons, there from the
// start, use it to say who receives the text.

/** Hosts that are this computer, reached over plain http. The content
 *  security policy (public/_headers, desktop/page.js) allows these two. */
const LOOPBACK = new Set(["localhost", "127.0.0.1"]);

export type AiAddress =
  | {
      ok: true;
      /** What requests go to: `${base}/chat/completions`, `${base}/models`. */
      base: string;
      /** Who receives the text, as a writer reads it. */
      host: string;
      /** A server on this computer. */
      local: boolean;
    }
  | { ok: false; reason: string };

/** The address as typed, read. Only https, or http to this computer; no
 *  user name or password in it, nothing after `?` or `#`. A pasted address
 *  of the chat or models endpoint itself counts as its base. */
export function aiAddress(typed: string): AiAddress {
  const text = typed.trim();
  if (!text) return { ok: false, reason: "Enter the provider’s address." };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
    ? text
    : `${/^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(text) ? "http" : "https"}://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, reason: "That isn’t a web address." };
  }
  const local = LOOPBACK.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
    return {
      ok: false,
      reason:
        "The address has to start with https://. Only a server on this computer (localhost) can use http://.",
    };
  if (url.username || url.password)
    return {
      ok: false,
      reason: "Leave the name and password out of the address.",
    };
  if (url.search || url.hash)
    return { ok: false, reason: "Leave out anything after ? or #." };
  const path = url.pathname
    .replace(/\/+$/, "")
    .replace(/\/(chat\/completions|models)$/, "");
  return { ok: true, base: `${url.origin}${path}`, host: url.host, local };
}
