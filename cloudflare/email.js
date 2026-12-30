// How Faden's emails look and leave, and the waitlist's request to confirm an
// address. That one holds the link and a few lines, never the writer's name.
// The account's emails are in account/emails.js.
//
// sendEmail is the only code that knows how mail leaves: AhaSend's HTTPS
// API (AhaSend B.V., the Netherlands), with the Worker secrets
// AHASEND_ACCOUNT_ID and AHASEND_API_KEY (see
// docs/maintainers/deploying-web.md). Another provider would replace this
// one function.

export const SENDER = { email: "hello@fdn.md", name: "Faden" };
export const REPLY_TO = "contact@fdn.md";
const API = "https://api.ahasend.com/v2/accounts";

/** Whether the Worker has what it needs to send. */
export const canSend = (env) =>
  Boolean(env.AHASEND_ACCOUNT_ID && env.AHASEND_API_KEY);

/** Sends one message. Throws when AhaSend doesn't take it: no connection,
 *  a refused key, too many requests or no credits left, or a recipient it
 *  rejects. */
export async function sendEmail(env, { to, subject, text, html }) {
  if (!canSend(env)) throw new Error("No AhaSend account set.");
  const response = await fetch(
    `${API}/${encodeURIComponent(env.AHASEND_ACCOUNT_ID)}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.AHASEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: SENDER,
        recipients: [{ email: to }],
        reply_to: { email: REPLY_TO },
        subject,
        text_content: text,
        html_content: html,
        // No open or click tracking, and AhaSend keeps the message and its
        // delivery data for one day only.
        tracking: { open: false, click: false },
        retention: { metadata: 1, data: 1 },
      }),
    },
  );
  // 202 means taken; each recipient still has its own status.
  const body = await response.json().catch(() => null);
  const status = body?.data?.[0]?.status;
  if (
    response.status !== 202 ||
    (status !== "queued" && status !== "scheduled")
  )
    throw new Error(`AhaSend answered ${response.status}.`);
}

export const escape = (value) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

export const SANS =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
export const MONO =
  "ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace";

// Dark colours, for mail programs that follow the system's dark mode
// (prefers-color-scheme) and for Outlook's ([data-ogsc]).
const DARK = `body, .bg { background: #191816 !important; }
.card { background: #272624 !important; }
.ink, h1.h, .lead { color: #eceae5 !important; }
.muted, .kicker { color: #bcb8ae !important; }
.faint, .faint a { color: #8f8b82 !important; }
.btn { background: #eceae5 !important; color: #272624 !important; }
.light-img { display: none !important; }
.dark-img { display: block !important; }`;
const forOutlook = (dark) =>
  dark
    .split("\n")
    .map((rule) =>
      rule
        .split(" { ")[0]
        .split(", ")
        .map((selector) => `[data-ogsc] ${selector}`)
        .join(", ")
        .concat(" { ", rule.split(" { ")[1]),
    )
    .join("\n");

/** The first words a mail program shows beside the subject, and spacers after
 *  them, so that it shows no more of the email there. */
const hidden = (preview) =>
  `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:transparent;opacity:0">${preview}${"&#8199;&#65279;&#847;".repeat(6)}</div>\n`;

/** A button that opens `link`. Outlook has to be told its width. */
export function button(link, label, width) {
  const href = escape(link);
  return `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${href}" style="height:46px;v-text-anchor:middle;width:${width}px" arcsize="18%" stroke="f" fillcolor="#292c28"><center style="color:#fcfbf8;font-family:Segoe UI,Arial,sans-serif;font-size:15px;font-weight:600">${label}</center></v:roundrect><![endif]--><!--[if !mso]><!--><a class="btn" href="${href}" style="display:inline-block;background:#292c28;color:#fcfbf8;font-family:${SANS};font-size:15px;font-weight:600;line-height:20px;text-decoration:none;padding:13px 24px;border-radius:8px;mso-hide:all">${label}</a><!--<![endif]-->`;
}

/** An email in Faden's colours: rows of the table `card`, and the app's icon
 *  under it. Pictures come from `site` (under /email/), at the same address
 *  for everyone. `dark` adds to the dark colours. */
export function emailPage({ title, site, preview, card, dark }) {
  const colors = dark ? `${DARK}\n${dark}` : DARK;
  return `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,address=no,email=no,date=no,url=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${title}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
<style>
:root { color-scheme: light dark; supported-color-schemes: light dark; }
body { margin:0; padding:0; -webkit-text-size-adjust:100%; }
a { text-decoration-thickness: 1px; text-underline-offset: 2px; }
.dark-img { display:none; mso-hide:all; }
@media (max-width: 600px) { .outer { padding: 0 !important; } .card { border-radius: 0 !important; } .inner { padding: 28px 22px 32px !important; } .foot { padding: 20px 22px 32px !important; } h1.h { font-size: 24px !important; line-height: 30px !important; } }
@media (prefers-color-scheme: dark) {
${colors}
}
${forOutlook(colors)}
</style>
</head>
<body class="bg" style="margin:0;padding:0;background:#ebe9e4">
${preview ? hidden(preview) : ""}<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ebe9e4">
<tr><td align="center" class="outer" style="padding:40px 16px">
<!--[if mso]><table role="presentation" width="560" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
<table role="presentation" class="card" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#fcfbf8;border-radius:14px;overflow:hidden">
${card}
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">
<tr><td class="foot" style="padding:22px 44px 8px;text-align:left">
<img src="${site}/email/fdn-icon-80.png" width="28" height="28" alt="Faden" style="display:block;width:28px;height:28px;border:0;border-radius:6px;font-family:${MONO};font-size:15px;font-weight:700;color:#292c28">
<p class="faint" style="margin:12px 0 0;font-family:${SANS};font-size:13px;line-height:20px;color:#8a867e">A simple editor for writers<br><a href="https://writer.fdn.md" style="color:#8a867e">writer.fdn.md</a><br>Questions? Reply to this email.</p>
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>`;
}

/** The confirmation email for the link `link`: a band of the waitlist's
 *  window-light photo, the button and the plain link. */
export function confirmationEmail(link) {
  const site = new URL(link).origin;
  const subject = "Confirm your email for Faden’s waitlist";
  const text = [
    "Confirm your email",
    "",
    "Someone, hopefully you, asked to join Faden’s waitlist for accounts and sync with this address.",
    "",
    "To confirm, open this link:",
    link,
    "",
    "The link is valid for 7 days. If you didn’t ask, ignore this email: without confirmation the address is deleted after 7 days.",
    "",
    "Questions? Reply to this email.",
    "",
    "Faden, a simple editor for writers",
    "https://writer.fdn.md",
  ].join("\n");
  const href = escape(link);
  const photo = "An open notebook and a pen on a desk in window light";
  const card = `<tr><td style="font-size:0;line-height:0"><img class="light-img" src="${site}/email/window-band-light.jpg" width="560" height="210" alt="${photo}" style="display:block;width:100%;max-width:560px;height:auto;border:0;background:#dedad2;color:#5f5c55;font-family:${SANS};font-size:13px;"><!--[if !mso]><!--><img class="dark-img" src="${site}/email/window-band-dark.jpg" width="560" height="210" alt="${photo}" style="width:100%;max-width:560px;height:auto;border:0;"><!--<![endif]--></td></tr>
<tr><td class="inner" style="padding:36px 44px 40px;text-align:left">
<p class="kicker" style="margin:0 0 10px;font-family:${SANS};font-size:11px;line-height:16px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#5f5c55">Accounts are coming</p>
<h1 class="h" style="margin:0 0 14px;font-family:${SANS};font-size:26px;line-height:32px;font-weight:600;letter-spacing:-0.015em;color:#292c28">Confirm your email</h1>
<p class="lead" style="margin:0 0 26px;font-family:${SANS};font-size:16px;line-height:25px;color:#292c28">Someone, hopefully you, asked to join Faden’s waitlist for accounts and sync with this address.</p>
<div style="margin:0 0 26px">${button(link, "Confirm your email", 210)}</div>
<p class="muted" style="margin:0 0 6px;font-family:${SANS};font-size:13px;line-height:20px;color:#5f5c55">Or paste this link into your browser:</p>
<p style="margin:0;font-family:${MONO};font-size:12.5px;line-height:19px;word-break:break-all"><a class="ink" href="${href}" style="color:#5f5c55;text-decoration:underline">${href}</a></p>
<p class="muted" style="margin:24px 0 0;font-family:${SANS};font-size:14px;line-height:22px;color:#5f5c55">The link is valid for 7 days. If you didn’t ask, ignore this email: without confirmation the address is deleted after 7 days.</p>
</td></tr>`;
  const html = emailPage({
    title: subject,
    site,
    preview:
      "One press and you’re on the waitlist for accounts and sync. The link works for 7 days.",
    card,
  });
  return { subject, text, html };
}
