import React from "react";
import { createRoot } from "react-dom/client";
// Tailwind declares the cascade layer order (theme, base, components,
// utilities). It must be the first stylesheet, otherwise the app's
// `@layer components` rules rank below Tailwind's preflight reset.
import "./theme.css";
import "./style.css";
import "./phoneBars.css";
import App from "./App";
import { loadFlagged } from "./flagged";
import { flagOn } from "./flags";
import { adoptStoneLook } from "./appearance";
import { applyBootAppearance } from "./applyAppearance";
import { TooltipProvider } from "./components/ui/tooltip";
import { guardConfirmButtons } from "./confirmGuard";
import { markKeyboardMoves } from "./ui/keyboardRings";
import { startOfflineSupport } from "./offline/offline";
import { UpdateStatus } from "./offline/OfflineUi";
// The new look, while it is built: its theme and its surfaces.
if (flagOn("stone")) {
  adoptStoneLook();
  document.documentElement.classList.add("stone");
  markKeyboardMoves();
}
// Paint the last used theme before the workspace loads.
applyBootAppearance();
startOfflineSupport();
guardConfirmButtons();
const render = () =>
  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      {/* In the new look a tooltip closes as soon as the pointer leaves
          its button, never kept open by moving onto it. */}
      <TooltipProvider
        delayDuration={400}
        disableHoverableContent={flagOn("stone")}
      >
        <App />
        <UpdateStatus />
      </TooltipProvider>
    </React.StrictMode>,
  );
const loading = loadFlagged();
if (loading) void loading.then(render);
else render();
