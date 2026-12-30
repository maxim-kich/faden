// The waitlist for accounts and sync, from the account button. Loads on
// demand, its photo included.
import { useId, useRef, useState, type FormEvent } from "react";
import { Link, LockKeyhole, MonitorSmartphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  formProblem,
  fullName,
  tidyForm,
  type WaitlistEntry,
  type WaitlistForm,
} from "../core/waitlist";
import {
  newWaitlistKey,
  rememberJoined,
  sendToWaitlist,
} from "../platform/waitlist";
import { PanelFooter } from "../Panel";
import "./waitlist.css";
import windowDark from "./waitlist-window-dark.webp";
import windowLight from "./waitlist-window-light.webp";

/** Where Faden says what it does with the name and email (Art. 13 GDPR). */
const PRIVACY_NOTICE =
  "https://github.com/maxim-kich/faden/blob/main/PRIVACY.md#privacy-notice";

/** What an account brings, each by its lead only. */
const BRINGS = [
  [MonitorSmartphone, "Your writing on all your devices."],
  [LockKeyhole, "Encrypted before it leaves your device."],
  [Link, "Share privately."],
] as const;

/** Window light on a stone wall and an open notebook, a photo by Sevde
 *  Şen (Pexels License; see THIRD_PARTY_NOTICES.md), graded once for the
 *  light themes and once for the dark. Only decoration, so no alt text. */
function WaitlistPhoto() {
  return (
    <div className="waitlist-art">
      <img className="waitlist-photo light" src={windowLight} alt="" />
      <img className="waitlist-photo dark" src={windowDark} alt="" />
    </div>
  );
}

type Done = "added" | "later" | "sent-recently" | "already";
const EMPTY: WaitlistForm = {
  firstName: "",
  lastName: "",
  email: "",
  website: "",
};

/** The waitlist dialog. With `joined` (from the account menu's "Send the
 *  email again"), the form starts with the name and email given before,
 *  to send again or to correct the address. */
export default function WaitlistDialog({
  close,
  joined,
}: {
  close: () => void;
  joined?: WaitlistEntry | null;
}) {
  const ids = useId();
  const first = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState<WaitlistForm>(() =>
    joined
      ? {
          ...EMPTY,
          firstName: joined.firstName,
          lastName: joined.lastName,
          email: joined.email,
        }
      : EMPTY,
  );
  const [entry, setEntry] = useState<WaitlistEntry | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // This device wouldn't keep who joined.
  const [unkept, setUnkept] = useState(false);

  const field =
    (name: keyof WaitlistForm) => (e: React.ChangeEvent<HTMLInputElement>) =>
      setForm((old) => ({ ...old, [name]: e.target.value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const sent = tidyForm(form);
    const wrong = formProblem(sent);
    setProblem(wrong);
    if (wrong) return;
    setBusy(true);
    const key = newWaitlistKey();
    const answer = await sendToWaitlist(sent, key);
    setBusy(false);
    if (answer.kind === "problem") {
      setProblem(answer.message);
      setFailed(true);
      return;
    }
    const who = {
      firstName: sent.firstName,
      lastName: sent.lastName,
      email: sent.email,
    };
    // Confirmed already: nothing left to ask the server.
    setUnkept(
      !rememberJoined(
        answer.kind === "already"
          ? { ...who, key, status: "confirmed" }
          : { ...who, key },
      ),
    );
    setEntry(who);
    setDone(answer.kind);
  }

  const input = (
    name: "firstName" | "lastName" | "email",
    label: string,
    autoComplete: string,
  ) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`${ids}-${name}`}>{label}</Label>
      <Input
        ref={name === "firstName" ? first : undefined}
        id={`${ids}-${name}`}
        type={name === "email" ? "email" : "text"}
        autoComplete={autoComplete}
        maxLength={name === "email" ? 254 : 100}
        value={form[name]}
        onChange={field(name)}
      />
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        panel
        showCloseButton={false}
        className="waitlist-dialog"
        // The account button gives the focus back to itself.
        onCloseAutoFocus={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          first.current?.focus();
        }}
      >
        {done && entry ? (
          <div className="waitlist-sheet">
            <div className="panel-title">
              <DialogTitle>
                {done === "already"
                  ? "You’re already on the waitlist"
                  : done === "later"
                    ? "Almost on the waitlist"
                    : "Check your email"}
              </DialogTitle>
              <DialogDescription>
                {done === "added"
                  ? "Open the link in the email Faden sent you to confirm your address. The link is valid for 7 days."
                  : done === "later"
                    ? "Faden will email you a link to confirm your address, usually within a day. There is nothing to do until then."
                    : done === "sent-recently"
                      ? "Faden sent you an email less than a day ago. Check your spam folder. You can ask for a new one tomorrow."
                      : "When accounts open, your invitation comes by email."}
              </DialogDescription>
            </div>
            <div className="panel-body">
              <dl className="waitlist-entry">
                <dt>Name</dt>
                <dd>{fullName(entry)}</dd>
                <dt>Email</dt>
                <dd>{entry.email}</dd>
              </dl>
              {unkept && (
                <p className="panel-error" role="alert">
                  This browser didn’t keep your name, so next time the button
                  says Join waitlist again. Your place on the waitlist doesn’t
                  depend on it.
                </p>
              )}
            </div>
            <PanelFooter>
              <DialogClose asChild>
                <Button size="sm">Done</Button>
              </DialogClose>
            </PanelFooter>
          </div>
        ) : (
          <div className="waitlist-sheet">
            <div className="panel-title">
              <DialogTitle>Accounts are coming</DialogTitle>
            </div>
            <form className="panel-form" onSubmit={submit} noValidate>
              <div className="panel-body">
                <div className="waitlist-names">
                  {input("firstName", "First name", "given-name")}
                  {input("lastName", "Last name", "family-name")}
                </div>
                {input("email", "Email", "email")}
                {/* For bots only: people never see it and leave it empty. */}
                <div className="waitlist-website" aria-hidden>
                  <label>
                    Website
                    <input
                      tabIndex={-1}
                      autoComplete="off"
                      value={form.website}
                      onChange={field("website")}
                    />
                  </label>
                </div>
                {problem && (
                  <p className="panel-error" role="alert">
                    {problem}
                  </p>
                )}
                <div className="waitlist-brings">
                  <h3>What an account brings</h3>
                  <ul>
                    {BRINGS.map(([Icon, lead]) => (
                      <li key={lead}>
                        <Icon size={16} aria-hidden />
                        {lead}
                      </li>
                    ))}
                  </ul>
                </div>
                {/* Last, right before the buttons that send the data, and
                    still the dialog's description. */}
                <DialogDescription className="waitlist-privacy-line">
                  Faden keeps your name and email only to confirm your address
                  and send you the invitation.{" "}
                  {/* A new tab on the web; the desktop app hands the address
                      to the system browser (setWindowOpenHandler in
                      desktop/main.js). */}
                  <a
                    className="waitlist-privacy"
                    href={PRIVACY_NOTICE}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Privacy notice
                  </a>
                </DialogDescription>
              </div>
              <PanelFooter>
                <DialogClose asChild>
                  <Button type="button" variant="ghost" size="sm">
                    Cancel
                  </Button>
                </DialogClose>
                <Button type="submit" size="sm" disabled={busy}>
                  {busy
                    ? "Joining…"
                    : failed
                      ? "Try again"
                      : "Join the waitlist"}
                </Button>
              </PanelFooter>
            </form>
          </div>
        )}
        <WaitlistPhoto />
        <DialogClose asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="panel-close"
            aria-label="Close dialog"
          >
            <X size={18} />
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}
