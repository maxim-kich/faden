// The account's emails. Every word is agreed with Faden's owner; so is how
// they look: a card with one thing big on it, and no photo.
//
// None holds anything a stranger could have written: not the name a device
// gives itself, for one.
import {
  button,
  canSend,
  emailPage,
  escape,
  MONO,
  SANS,
  sendEmail,
} from "../email.js";

/** Whether an email can go out. `env.MAIL` is the local server's: a function
 *  that shows it on the terminal. A Worker's settings can't hold a function,
 *  so a site never shows an email instead of sending it. */
export const canMail = (env) => typeof env.MAIL === "function" || canSend(env);

export const mail = (env, to, message) =>
  typeof env.MAIL === "function"
    ? env.MAIL({ to, ...message })
    : sendEmail(env, { to, ...message });

// The parts of an email. Each is [its HTML, its plain text].
const paragraph = (kind, style) => (text) => [
  `<p class="${kind}" style="margin:0 0 ${style}">${escape(text)}</p>`,
  text,
];
const heading = (text) => [
  `<h1 class="h" style="margin:0 0 14px;font-family:${SANS};font-size:26px;line-height:32px;font-weight:600;letter-spacing:-0.015em;color:#292c28">${escape(text)}</h1>`,
  text,
];
const lead = paragraph(
  "lead",
  `20px;font-family:${SANS};font-size:16px;line-height:25px;color:#292c28`,
);
const small = paragraph(
  "muted",
  `12px;font-family:${SANS};font-size:14px;line-height:22px;color:#5f5c55`,
);
/** One line that has to be seen. An address may be too long for it. */
const strong = paragraph(
  "lead",
  `22px;font-family:${SANS};font-size:16px;line-height:25px;font-weight:600;overflow-wrap:anywhere;color:#292c28`,
);
/** A code, in a table because Outlook gives only cells a colour and room. */
const code = (text, look = "background:#efece5;color:#292c28", kind = "") => [
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px"><tr><td class="code${kind}" align="center" style="padding:16px 20px;border-radius:8px;${look};font-family:${MONO};font-size:28px;line-height:36px;font-weight:600;letter-spacing:0.04em;white-space:nowrap">${escape(text)}</td></tr></table>`,
  text,
];
/** One that can't be taken back. */
const warning = (text) =>
  code(
    text,
    "background:#ffffff;border:2px solid #a8412f;color:#8c3123",
    " warning",
  );
const opens = (link, label, width) => [
  `<div style="margin:0 0 22px">${button(link, label, width)}</div>`,
  `${label}:\n${link}`,
];
const DARK = `.code { background: #33312e !important; color: #eceae5 !important; }
.warning { background: #272624 !important; border-color: #d0705f !important; color: #f0a598 !important; }`;

function email(site, subject, ...parts) {
  const card = `<tr><td class="inner" style="padding:36px 44px 28px;text-align:left">
${parts.map(([html]) => html).join("\n")}
</td></tr>`;
  return {
    subject,
    text: [
      ...parts.map(([, text]) => text),
      "Questions? Reply to this email.",
      "Faden, a simple editor for writers\nhttps://writer.fdn.md",
    ].join("\n\n"),
    html: emailPage({ title: escape(subject), site, card, dark: DARK }),
  };
}

const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );
const dayAndMonth = (time) => {
  const date = new Date(time);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
};

/** `until`: the last day on which it works all day. These words aren't agreed
 *  yet. */
export const invitationEmail = (address, site, until) =>
  email(
    site,
    "Your invitation to Faden",
    heading("Your invitation"),
    lead(
      "You can now have a Faden account. Sign in with the address this email came to:",
    ),
    strong(address),
    // After the "#", so that opening it sends the address to no server.
    opens(
      `${site}/#sign-in=${encodeURIComponent(address)}`,
      "Sign in to Faden",
      170,
    ),
    small(
      "Is your writing in another browser, or in Faden on your Home Screen? Then open Faden there and choose Sign in.",
    ),
    small(`The invitation works until ${dayAndMonth(until)}.`),
  );

/** Easier to read and to type. */
const inTwo = (digits) => `${digits.slice(0, 4)} ${digits.slice(4)}`;

export const codeEmail = (digits, site) =>
  email(
    site,
    `${inTwo(digits)} is your Faden code`,
    code(inTwo(digits)),
    lead("Your code to sign in to Faden. It works for 10 minutes."),
    small("Didn’t ask for it? Ignore this email, and give the code to nobody."),
  );

export const signedInEmail = (now, site) =>
  email(
    site,
    "Did you just sign in to Faden?",
    heading("Was this you?"),
    lead(
      `A device signed in to your account on ${dayAndMonth(now)} ${new Date(now).toISOString().slice(0, 4)} at ${new Date(now).toISOString().slice(11, 16)} UTC.`,
    ),
    small(
      "If it was, you can delete this email. If not, sign the device out in Faden under Devices, and change the password of your email.",
    ),
    opens(site, "Open Faden", 140),
  );

/** Has to look different from the one to sign in, so that nobody types or
 *  passes on this code in place of the other. */
export const deleteCodeEmail = (digits, site) =>
  email(
    site,
    "Delete your Faden account?",
    heading("Delete your account?"),
    warning(inTwo(digits)),
    lead(
      "Type this code in Faden to delete your account. It can’t be undone. The writing on your devices stays.",
    ),
    small(
      "It works for 10 minutes. Didn’t ask for it? Give it to nobody, and sign out devices you don’t know in Faden, under Devices.",
    ),
  );

export const deletedEmail = (site) =>
  email(
    site,
    "Your Faden account is deleted",
    heading("Your account is deleted"),
    lead(
      "Your writing stays on your devices, and you can go on using Faden without an account.",
    ),
  );
