# Architecture

Faden is one React app that runs in three places: the browser (the web app),
an Electron window (the desktop app), and a small local server for
`npm start`. There is no backend that stores writing.

## Three kinds of code

The code in `src/` falls into three kinds. `npm run lint` checks that each
reaches only what it may. Which files belong to which kind is listed in
`eslint.config.js`, and that list is the real map of the code; the rules
themselves are in `scripts/lint-boundaries.js`.

**Core** is the model of the writing and the rules for changing it: files and
folders, links between files, version history, search and replace, goals,
the saved records and the checks that keep them whole. Core code is plain
TypeScript. It imports no React, editor or icon packages, uses no browser
globals (`window`, `document`, `fetch`, storage), and imports no platform or
screen code. That keeps it easy to test with `node --test`. The rules of sync
between a writer's own devices (`src/sync/`) and the keys that lock what it
carries (`src/keys/`, [described here](encryption.md)) are core code too;
nothing in the app uses them yet.

**Platform** is the only code that knows where the app runs: IndexedDB,
`localStorage`, `navigator.storage`, the service worker and the desktop
bridge (the `window.fadenDesktop` object the desktop preload provides).

Platform code doesn't import screen code.

**Screen** is the React components and hooks (`*.tsx`). Screen
code shows things and reacts to the writer; it doesn't import storage
modules, and reaches the platform only through the functions platform code
offers.

`desktop/` and `src/` never import each other. They talk only through the
preload bridge.

### The exceptions list

When the rules came in, some existing code broke them. Those cases are
counted, per file and rule, in `eslint-suppressions.json`. The list only
shrinks:

- a new violation fails `npm run lint`;
- so does an entry whose violation is gone: remove it with
  `npm run lint -- --prune-suppressions`;
- inline `eslint-disable` comments are switched off.

Never add an entry to make a change pass. Move the code to where it belongs
instead.

### Code on its way

Most of today's code sits directly in `src/`, much of it in `src/App.tsx`,
with each file listed under its kind in `eslint.config.js`. New code goes in
`src/core/`, `src/platform/` or `src/ui/`, by its kind: the lint rules
already cover those folders. Put it where its kind belongs, not next to
whatever uses it.

## How saving works

The writing is held in memory as one **workspace**: files with their text,
folders, their order, settings and goals. Every change is saved shortly
after it is made, without the writer doing anything.

**Typing waits for a pause.** While the writer types, the editor's own
document is the newest text: it is turned into Markdown, put into the
workspace and saved once the writer pauses for half a second, and at least
every two seconds of unbroken typing (`src/core/pause.ts`). Until then the
session holds the edit (`hold` in `src/core/session.ts`): it counts as
unsaved, and it is applied first whenever anything changes the workspace,
reads the open file's text to act on it (`flushTyping` in `App.tsx`), or the
page goes.

**Records.** The workspace is stored as many small records, one per file
body, folder, version list and so on, each under a key that never changes
(`src/store/`). A save converts the workspace into records, compares them
with what was last read or written, and writes only those that changed. A
save that changes nothing writes nothing, so opening the writing never
writes.

**One transaction.** In the browser, a save is one IndexedDB transaction, and
a load reads everything in one transaction. A save goes ahead only if the
stored writing is still what this tab last read or wrote, so an older tab
can't overwrite what a newer one saved. Each file's text saves on its own, so
two tabs can each edit a different file. It counts as saved only once the
browser says it is on the disk (`strict` durability), so that a power cut
doesn't take a text that the app said was saved.

**Checked before written.** Records are checked for damage (a file without
its text, a folder in a loop, a record that can't be read) before a save
writes them and when they are loaded. Damaged writing is never opened or
written over: the app shows a recovery screen with a download of everything
stored.

**Version history** is kept out of the workspace: each file's versions are a
record of their own, which the workspace names. A changed version list is
written as a new record, committed together with the workspace that names
it, so the two always belong together.

**Formats.** A saved workspace and a backup carry a format number. A version
of the app never writes over a format newer than its own; it says the
writing was saved by a newer version instead.

**Backups** are the whole workspace as one JSON file. The desktop app also
writes them automatically into its data folder.

**Before records.** Older versions stored the workspace as a single value.
The first load that finds one moves it to records in one transaction, and
keeps the old value as it was. If the move can't be made, nothing is
written and the app saves the old way for that session.

## Loading on demand

What loads before the writer can start typing is kept small: the check's
size budget step, which runs after the build, fails when the first
JavaScript or CSS grows past the limits in `scripts/budget.mjs` (after
gzip). Anything not needed to start writing
(export, version history, settings panels, the Markdown source editor)
loads on demand with a dynamic `import()`.

## Feature flags

Features that are built but not offered yet sit behind flags in
`src/flags.ts`. Dictation is offered, and has one to turn it off. A flag decides only what a writer sees and can do, never
what is stored. Set them for a build or the dev server with `FADEN_FLAGS`,
or for one visit with `?flags=name` in the address (`?flags=-name` turns one off).

Accounts have two. `accounts` shows them to whoever turns it on. `invited`
shows everybody "Sign in", in the waitlist's window and in the menu of who
joined it. They load only once that is pressed or an invitation's link is
opened, where somebody is signed in, or where sync has notes
(`src/platform/account/on.ts`). Everybody else loads and asks nothing of them. It is on
on staging, and off on the live site until the owner [turns it on](../maintainers/accounts.md#turning-it-on). To hide
accounts again in a release, set it back to `false` in `src/flags.ts`. On a
signed-in device:

- the writing stays, and nothing is lost;
- sync stops, but the sign-in, the keys and the notes are kept, and a later
  release with `invited` goes on with them;
- files deleted for good meanwhile are still noted for sync;
- versions that only sync kept whole are thinned out like all others.

## Offline

The production build includes a service worker (`pwa/`) that keeps every
built file, so the web app opens without a connection after one visit. The
development server never registers it. A new version waits until the
writer chooses **Reload**.
