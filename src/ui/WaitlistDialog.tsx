// The waitlist for accounts and sync, from the account button. Loads on
// demand, its picture included.
import { useId, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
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
import { rememberJoined, sendToWaitlist } from "../platform/waitlist";
import { PanelFooter } from "../Panel";
import "./waitlist.css";

/** Paper on the desk, its last line of writing a thread that runs on out
 *  of the page. Drawn in the theme's own colors, light or dark. */
function WaitlistPicture() {
  return (
    <svg
      className="waitlist-picture"
      viewBox="0 0 480 140"
      preserveAspectRatio="xMidYMin meet"
      aria-hidden
    >
      <g transform="rotate(-6 236 92)">
        <rect className="sheet under" x="176" y="24" width="116" height="150" />
      </g>
      <g transform="rotate(3 244 90)">
        <rect className="shadow" x="189" y="21" width="116" height="152" />
        <rect className="sheet" x="186" y="18" width="116" height="152" />
        <path className="heading" d="M200 38h44" />
        <path
          className="lines"
          d="M200 56h86M200 67h80M200 78h88M200 89h70M200 100h62"
        />
        <path
          className="thread"
          d="M200 111c7-4 12 4 19 0s12-4 19 0 12 4 19 0c18-6 34 6 52 10 24 6 40-4 44-16 4-13-12-19-20-10-9 10 4 24 26 24 30 1 54-14 78-16 20-2 36 2 56 0"
        />
      </g>
    </svg>
  );
}

type Done = "added" | "already";
const EMPTY: WaitlistForm = {
  firstName: "",
  lastName: "",
  email: "",
  website: "",
};

export default function WaitlistDialog({ close }: { close: () => void }) {
  const ids = useId();
  const first = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState(EMPTY);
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
    const answer = await sendToWaitlist(sent);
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
    setUnkept(!rememberJoined(who));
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
        <WaitlistPicture />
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
        {done && entry ? (
          <>
            <div className="panel-title">
              <DialogTitle>
                {done === "added"
                  ? "You’re on the waitlist"
                  : "You’re already on the waitlist"}
              </DialogTitle>
              <DialogDescription>
                When accounts open, your invitation comes by email.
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
                  says Join waitlist again. You’re on the waitlist all the same.
                </p>
              )}
            </div>
            <PanelFooter>
              <DialogClose asChild>
                <Button size="sm">Done</Button>
              </DialogClose>
            </PanelFooter>
          </>
        ) : (
          <>
            <div className="panel-title">
              <DialogTitle>Faden is looking for its first writers</DialogTitle>
              <DialogDescription>
                Accounts and sync are coming. Join the waitlist and you’ll get
                an invitation by email.
              </DialogDescription>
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
                <p className="panel-hint">
                  Faden keeps your name and email only to send you the
                  invitation.
                </p>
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
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
