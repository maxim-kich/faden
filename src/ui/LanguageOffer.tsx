// Offers a language the writer wants to dictate in and that isn't on this
// device: its size, the download, and what went wrong. Nothing is fetched
// before they press Download.
import { useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { spokenLanguage } from "../core/spokenText";
import { theVoice } from "../platform/voice";
import { comesWith, languageProgress } from "./languageWords";

export function LanguageOffer({
  code,
  children,
}: {
  code: string;
  /** What to do once it is there. */
  children: ReactNode;
}) {
  const voice = theVoice()!;
  const state = useSyncExternalStore(voice.subscribe, () =>
    voice.language(code),
  );
  const { name } = spokenLanguage(code);
  const progress = languageProgress(state);
  return (
    <div className="language-offer">
      <p>
        <strong>
          <span lang={code}>{name}</span>{" "}
          {state?.state === "ready"
            ? "is on this device now."
            : "isn’t on this device yet."}
        </strong>
        {progress && (
          <span role="status">
            {progress}
            {state?.state === "available" &&
              `, once. It works offline then. ${comesWith(voice, code)}`}
          </span>
        )}
      </p>
      {state?.state === "downloading" && (
        <progress aria-label={`Downloading ${name}`} value={state.progress} />
      )}
      <div>
        {state?.state === "ready" ? (
          children
        ) : state?.state === "downloading" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => voice.cancel(code)}
          >
            Cancel
          </Button>
        ) : (
          state && (
            <Button
              type="button"
              size="sm"
              onClick={() => voice.download(code)}
            >
              {state.state === "failed" ? "Try again" : "Download"}
            </Button>
          )
        )}
      </div>
    </div>
  );
}
