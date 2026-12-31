import React from "react";
import { createRoot } from "react-dom/client";
// Tailwind declares the cascade layer order (theme, base, components,
// utilities). It must be the first stylesheet, otherwise the app's
// `@layer components` rules rank below Tailwind's preflight reset.
import "./theme.css";
import "./style.css";
import "./phoneBars.css";
import App from "./App";
import { loadFlagged, useAccounts } from "./flagged";
import { applyBootAppearance } from "./applyAppearance";
import { TooltipProvider } from "./components/ui/tooltip";
import { guardConfirmButtons } from "./confirmGuard";
import { markKeyboardMoves } from "./ui/keyboardRings";
import { startOfflineSupport } from "./offline/offline";
import { UpdateStatus } from "./offline/OfflineUi";
// The look's surfaces: after every other stylesheet the first render loads,
// so where they are unlayered and as specific, they win.
import "./ui/strips.css";
import "./ui/controls.css";
import "./ui/panels.css";
import "./ui/dialogs.css";
import "./ui/margin.css";
import "./ui/phone.css";
markKeyboardMoves();
// Paint the last used theme before the workspace loads.
applyBootAppearance();
startOfflineSupport();
guardConfirmButtons();
function Accounts() {
  const part = useAccounts();
  return part && <part.AccountWindow />;
}
const render = () =>
  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      {/* A tooltip closes as soon as the pointer leaves its button, never
          kept open by moving onto it. */}
      <TooltipProvider delayDuration={400} disableHoverableContent>
        <App />
        <Accounts />
        <UpdateStatus />
      </TooltipProvider>
    </React.StrictMode>,
  );
const loading = loadFlagged();
if (loading) void loading.then(render);
else render();
