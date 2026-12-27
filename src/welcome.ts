// The one document a brand-new workspace starts with. After that it is the
// writer's: nothing puts it back once it is edited, renamed or deleted.
// Everything here must be true where it is read, so the browser and the
// desktop app each have their own words for where the writing is.

export const WELCOME_TITLE = "Welcome";

export const welcomeMarkdown = (desktop: boolean) =>
  `Faden is a simple place to write. ${
    desktop
      ? `Your writing is saved on this computer, in Faden’s own data folder. Files you open from elsewhere change only when you save them.`
      : `Your writing is saved in this browser, on this device.`
  }

- Nothing you write is sent to a server unless you start an AI proofread. That sends the text you proofread to the AI provider you set up in Settings → AI.
- Your writing doesn’t appear on your other devices${desktop ? "" : " or in other browsers"}.
- ${
    desktop
      ? "If this computer is lost or breaks"
      : "If this browser’s data is cleared, or this device is lost"
  }, your writing goes with it. Keep a backup somewhere else.

## Settings

- **Appearance:** light or dark, themes, fonts and text size.
- **Storage and backup:** back up your writing, or restore a backup.
- **Keybindings:** keyboard shortcuts.
- **Dictation:** turn on speaking into the page.
- **AI:** turn on proofreading with your own AI provider.
- **About:** ${desktop ? "Faden’s version" : "Faden’s version, and whether it works offline"}.

This is an ordinary file. Edit it, rename it or delete it, and press + above your files to start a new one.
`;
