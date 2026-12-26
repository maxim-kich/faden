# The desktop app

The desktop app is the same web app, in an Electron window. Its code is in
`desktop/`:

- `main.js`: the main process. It creates the window, handles closing, and
  answers the page's requests.
- `preload.cjs`: the bridge. It gives the page one object,
  `window.fadenDesktop`, with the few things it may ask the main process
  for. The page has no Node access of its own (`contextIsolation`,
  `sandbox`).
- `page.js`: serves the built app (`dist/`) at `faden://app`.
- `files.js`, `export.js`: files the writer opens or saves, and exports.
- `backups.js`, `history.js`, `restoreCopies.js`: files in the data folder.

`desktop/` and `src/` never import each other; they talk only through the
bridge.

## Running it

```sh
npm run desktop            # build, then start the app
npm run test:desktop       # the desktop tests (run npm run build first)
npm run desktop:dir        # package it into release/, without an installer
npm run desktop:package    # package it with installers
```

On Linux without a display, run the tests under a virtual display:
`xvfb-run -a npm run test:desktop`.

`FADEN_USER_DATA=<folder>` starts the app with another data folder, which
the desktop tests use so they never touch real writing.
`FADEN_DESKTOP_EXECUTABLE` points the desktop tests at a packaged app
instead of the checkout.

## Where the writing lives

The page runs at `faden://app`, a secure custom scheme with its own storage,
like a website. The writing is stored the same way as in the browser: as
records in that page's IndexedDB, inside the app's data folder. The main
process doesn't read or write it.

So three things must never change, or the app would open without the
writing:

- the page's address, `faden://app` (`desktop/page.js`);
- the app's name, which names the data folder;
- the data folder itself (Electron's `userData` folder, named after the app).

The test "the page keeps its address" in `tests/desktop/desktop.spec.ts`
guards the first.

The main process does write a few files of its own in the data folder:

- `backups/`: automatic backups, ordinary backup files the page sends every
  10 minutes while the writing changes and when the window closes. The
  newest three are kept.
- `before-restore/`: safety copies made before a restore.
- `file-handles.json`: which files on disk the writer opened, so
  **Save selected file** can write back to them.
- `workspace.json` and `history/`: the storage of older versions. The page
  moves it into records once; if the move fails, the app keeps saving there
  for that session.

Every file is written to a new name, flushed, then renamed into place, so a
crash never leaves half a file.

## Closing

Closing the window asks the page to save first. If a save fails or doesn't
finish, the app asks before it closes, or stays open.

## Links and windows

The window only ever shows `faden://app`. A link to a web page opens in the
system browser; anything else is refused. The app opens no second window.

## Permissions

The page gets one permission: the microphone, without the camera, for
dictation (`setPermissionRequestHandler` in `desktop/main.js`). macOS asks the
writer the first time. Its question needs `NSMicrophoneUsageDescription`
(`build.mac.extendInfo`), and a signed app needs the entitlement in
`assets/entitlements.mac.plist`.

## Packaging

`electron-builder` packages the app, with its settings under `build` in
`package.json`. The package holds `dist/`, `desktop/`, `server/` and the
production dependencies. Electron's own `LICENSE.electron.txt` and Chromium's
`LICENSES.chromium.html` stay beside the app.

`build.appId` (`md.fdn.faden`) identifies the app to installers and the
system. A changed id makes them treat the app as a different one, so change
it only with a plan for existing installs.

The builds are not code-signed. See
[releasing](../maintainers/releasing.md).
