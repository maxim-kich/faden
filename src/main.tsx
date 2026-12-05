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
import { applyBootAppearance } from "./applyAppearance";
import { TooltipProvider } from "./components/ui/tooltip";
import { guardConfirmButtons } from "./confirmGuard";
import { startOfflineSupport } from "./offline/offline";
import { UpdateStatus } from "./offline/OfflineUi";
// Paint the last used theme before the workspace loads.
applyBootAppearance();
startOfflineSupport();
guardConfirmButtons();
const render = () =>
  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <TooltipProvider delayDuration={400}>
        <App />
        <UpdateStatus />
      </TooltipProvider>
    </React.StrictMode>,
  );
const loading = loadFlagged();
if (loading) void loading.then(render);
else render();
