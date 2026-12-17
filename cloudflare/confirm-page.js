// The small page the confirmation email links to (cloudflare/waitlist.js).
// Mail programs open links on their own to check them, so opening the page
// confirms nothing: its Confirm button does, with a POST. Plain HTML in
// Faden's colours, with no script; its one picture comes from the site
// itself (public/email/).

const escape = (value) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

const SANS =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const STYLE = `
:root { color-scheme: light dark; --ink: #292c28; --paper: #fcfbf8; --desk: #ebe9e4; --muted: #5f5c55; --btn: #292c28; --on-btn: #fcfbf8; --photo-bg: #dedad2; }
@media (prefers-color-scheme: dark) { :root { --ink: #eceae5; --paper: #272624; --desk: #191816; --muted: #bcb8ae; --btn: #eceae5; --on-btn: #272624; --photo-bg: #2e2c29; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 32px 16px; background: var(--desk); color: var(--ink); font: 16px/1.55 ${SANS}; -webkit-font-smoothing: antialiased; }
main { width: 100%; max-width: 30rem; background: var(--paper); border-radius: 16px; overflow: hidden; box-shadow: 0 1px 2px rgb(0 0 0 / .05), 0 12px 32px -12px rgb(0 0 0 / .18); }
.art { height: 180px; background: var(--photo-bg); }
.art img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: 50% 60%; }
.sheet { padding: 28px 36px 34px; }
.kicker { margin: 0 0 8px; font-size: 11px; line-height: 16px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
h1 { margin: 0 0 10px; font-size: 24px; line-height: 30px; font-weight: 600; letter-spacing: -0.015em; }
p { margin: 0 0 22px; color: var(--muted); }
button { font: 600 15px/20px ${SANS}; padding: 12px 26px; border: 0; border-radius: 8px; background: var(--btn); color: var(--on-btn); cursor: pointer; }
button:hover { opacity: .9; }
button:focus-visible, a:focus-visible { outline: 2px solid var(--ink); outline-offset: 3px; }
a { color: var(--ink); text-underline-offset: 3px; text-decoration-thickness: 1px; }
.back { margin: 0; font-size: 15px; }
@media (max-width: 600px) { body { padding: 0; place-items: stretch; } main { max-width: none; border-radius: 0; box-shadow: none; min-height: 100vh; } .sheet { padding: 24px 22px 32px; } .art { height: 150px; } }
`;

/** Headers for every answer of the page: no caching, no framing, nothing
 *  loaded from elsewhere, the link's token never passed to another site
 *  ("same-origin", not "no-referrer", so the form's POST still says where
 *  it comes from, which the local server checks). */
export const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Robots-Tag": "noindex",
};

/** The page: a band of the waitlist's window-light photo, from the site
 *  itself (public/email/), only the one for the light or dark scheme
 *  loaded; then the kicker, the title and `body`. */
function page(title, body) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(title)} | Faden</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<div class="art"><picture><source srcset="/email/window-band-dark.jpg" media="(prefers-color-scheme: dark)"><img src="/email/window-band-light.jpg" alt=""></picture></div>
<div class="sheet">
<p class="kicker">Accounts are coming</p>
<h1>${escape(title)}</h1>
${body}
</div>
</main>
</body>
</html>`;
}

/** The page the link opens: a button that confirms. */
export const askPage = (token) =>
  page(
    "Confirm your email",
    `<p>Press Confirm to join Faden’s waitlist for accounts and sync.</p>
<form method="post">
<input type="hidden" name="token" value="${escape(token)}">
<button type="submit">Confirm</button>
</form>`,
  );

/** Back to the app, on the site the link came from. */
const BACK = `<p class="back"><a href="/">Back to writing in Faden</a></p>`;

/** What the button's POST led to. */
export const resultPage = (outcome) =>
  outcome === "confirmed"
    ? page(
        "You’re on the waitlist",
        `<p>Your email is confirmed. When accounts open, your invitation comes by email.</p>${BACK}`,
      )
    : outcome === "already"
      ? page(
          "You’re already on the waitlist",
          `<p>This email was confirmed before. When accounts open, your invitation comes by email.</p>${BACK}`,
        )
      : outcome === "busy"
        ? page(
            "Not confirmed yet",
            "<p>Faden couldn’t confirm your email just now. Wait a minute, then open the link again.</p>",
          )
        : page(
            "This link doesn’t work",
            "<p>It may be more than 7 days old. Join the waitlist again in Faden to get a new link.</p>",
          );
