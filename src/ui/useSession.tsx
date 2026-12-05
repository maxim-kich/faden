import { useState } from "react";
import { createSession } from "../core/session";
import { trackWriting } from "../goals";
import type { Workspace } from "../types";

/**
 * The workspace state, with every change passed through `trackWriting` so
 * words written are counted whichever way an edit arrives. The session holds
 * the newest workspace; React state mirrors it for rendering.
 */
export function useSession() {
  const [workspace, show] = useState<Workspace | null>(null);
  // Made once, and told to show every change from its first one on. React
  // may call this twice in development; the extra session is never used.
  const [session] = useState(() => {
    const made = createSession({ track: trackWriting });
    made.subscribe(() => show(made.get()));
    return made;
  });
  const [latest] = useState(() => ({
    get current() {
      return session.get();
    },
  }));
  return [workspace, session.set, latest] as const;
}
