# Working on Faden: a guide for coding agents

Faden is a local-first editor for writers: a React app (`src/`) that runs in
the browser and inside an Electron shell (`desktop/`). There is no server
that holds writing. Read [CONTRIBUTING.md](CONTRIBUTING.md) for the rules that
apply to every contributor; this file adds what an agent needs to work
safely. [docs/roadmap.md](docs/roadmap.md) says what is planned and what
has been decided against; check it before designing a new feature.

## Code map

- `src/`: the app. Its code falls into three kinds, which `npm run lint`
  keeps apart. Which file is which is listed in `eslint.config.js`: that
  list is the map.
  - **Core**: the model of the writing and the rules for changing it. No
    React, no screen code, no browser or desktop APIs. Unit tests cover it.
  - **Platform**: the only code that knows where it runs: IndexedDB,
    `localStorage`, the desktop bridge, the service worker, storage
    persistence.
  - **Screen**: components and hooks (`*.tsx`). Screen code doesn't import
    storage.
- `desktop/`: the Electron main process and preload. The page is served at
  `faden://app` from the built `dist/` (`desktop/page.js`).
- `server/`: a small local server for `npm start`.
- `pwa/`: the offline worker and the build step that writes it.
- `cloudflare/`, `wrangler.jsonc`: the deployed web app.
- `scripts/`: the checks, the size budget, deploy helpers, the license list.
- `tests/*.test.js`: unit tests (`node --test`). `tests/browser/`: browser
  tests (Playwright). `tests/desktop/`: desktop app tests.

Most of today's code sits directly in `src/`, much of it in `src/App.tsx`.
New code goes in `src/core/`, `src/platform/` or `src/ui/`, by its kind; the
lint rules already cover those folders. Go by the boundaries, not by where a
similar file happens to be today.

## Commands

```sh
npm ci                                # install
npm run dev                           # development server, http://localhost:5173
npm test                              # unit tests
npm run lint                          # boundaries between core, platform and screen
npx tsc -b                            # types
npm run build                         # production build into dist/
npm run desktop                       # build and start the desktop app
npm run test:desktop                  # desktop tests (after npm run build)
npm run check:quick -- --affected     # static checks, build, unit tests, mapped specs in 3 browsers
npm run check                         # all tests, all three browsers, desktop tests
npm run licenses                      # rewrite THIRD_PARTY_NOTICES.md
```

## Boundaries

`npm run lint` enforces where code may reach. The rules are in
`scripts/lint-boundaries.js`; which files belong to core, platform and screen
is set in `eslint.config.js`.

- Core code uses no React, editor or icon packages, and no browser globals
  (`window`, `document`, `fetch`, storage and so on).
- Only platform code touches IndexedDB, `localStorage`, `navigator.storage`,
  the service worker or the desktop bridge.
- Screen code doesn't import storage modules.
- Platform code doesn't import screen code.
- `desktop/` and `src/` don't import each other: they talk only through the
  preload bridge.

`eslint-suppressions.json` lists the exceptions that existed when the rules
came in. It only shrinks. Never add an entry or raise a count; restructure
the code instead. When you remove a violation, run
`npm run lint -- --prune-suppressions`. Inline `eslint-disable` comments are
not allowed.

When you add a file, decide which kind it is and, if it isn't covered by a
folder, add it to the right list in `eslint.config.js`.

## Tests and checks

1. **While you code:** the unit tests your change affects
   (`node --test tests/goals.test.js`) and single browser tests in Chromium
   (`npx playwright test --config playwright.web.config.ts --project=chromium goals -g "title"`).
2. **Before review:** formatting (`npx prettier --check .`), `npm run lint`,
   `npx tsc -b`, the unit tests your change affects (or all of them with
   `npm test`; they are fast), and, in Chromium, the browser spec files you
   changed or that directly test what you changed. If your change touches
   `desktop/` or code the desktop app calls, also run
   `npm run build && npm run test:desktop`. GitHub CI runs the rest.
   `npm run check:quick -- --affected` picks spec files from your changes
   since the merge base with `origin/main`, by the map in
   `tests/browser/affects.mjs`, and runs them in all three browsers; a
   change to a widely used file such as `src/App.tsx` picks every spec and
   takes many minutes, work CI does on the pull request anyway.
3. **Review and CI together:** push, then ask for review straight away;
   GitHub CI runs the full suite on every push to a pull request, side by
   side with the review. Fix CI failures together with review findings.
4. **Before merge:** the "CI passed" check is green on the final commit.

Rules:

- Every file git tracks needs a line in `tests/browser/affects.mjs`; a unit
  test fails until a new file has one. When unsure, choose more specs, never
  fewer. Docs and repository files affect no browser test.
- Every browser test runs in Chromium, Firefox and WebKit. Skip a browser
  only when it can't do the thing tested, and say why in the test.
- Wait for conditions (`expect`, `expect.poll`), never for a fixed time.
  Helpers are in `tests/browser/helpers.ts`; take `test` and `expect` from
  `tests/browser/test.ts`.
- Run one test run at a time. Repeat a test only to diagnose a specific
  flaky test, with a fixed limit stated first.
- A test that needed its retry is a bug to fix, not to live with.

[docs/development/testing.md](docs/development/testing.md) explains the
checks in full.

## Protecting writers' data

People keep their only copy of their writing in Faden. These rules prevent
changes that would make it seem to disappear:

- **Never change storage key names** (in IndexedDB and `localStorage`),
  the offline worker's cache names or its messages, or the **saved format**
  of a workspace or backup. Older and newer versions of the app must keep
  reading what the other saved.
- **Never change the desktop app's page address** (`faden://app`, in
  `desktop/page.js`), its **name** or its **data folder**. The desktop app's
  writing lives in the browser database that belongs to that address and
  folder. The test "the page keeps its address" in
  `tests/desktop/desktop.spec.ts` guards this.
- **Names that keep the old spelling stay.** Faden was called Margin while
  it was built. Storage keys, the offline worker's cache prefix and message,
  the classes and ids a writer's custom CSS can target, and the names shared
  with other checkouts keep that spelling on purpose.
  `tests/kept-names.test.js` lists them and says why; never rename one.
- **Never change the web app's address** or the installed app's `id` in
  `public/manifest.webmanifest`.
- A save that fails must say so. Never swallow a storage error.
- Don't log, upload or send writing anywhere. The app makes no requests of
  its own beyond its own files (dictation's engine and languages are among
  them, at `/speech/`: downloaded only when the writer asks for a language,
  and by the desktop app from the web app's address; sound and spoken words
  never leave the device), with three exceptions: a request to the AI
  provider the writer set up in Settings → AI, and only when the writer
  starts it (`src/platform/ai.ts`); joining the waitlist, which sends
  only the name and email the writer typed and a random key
  (`src/platform/waitlist.ts`); and, only where accounts are on (by an
  invitation's link, a sign-in or the flag, `src/platform/account/on.ts`),
  signing in and out, which sends the email and the code the writer typed,
  the browser's and system's names, and the random keys of the sign-in, and
  making a recovery key, which sends the account key locked with it
  (`src/platform/account/requests.ts`). The requests without a press:
  opening Settings → AI with a saved OpenRouter key asks OpenRouter about
  that key, its credit and its list of models, with no writing; after
  joining, the app asks the waitlist whether the email was confirmed, with
  only the random key it sent with the join; and, where somebody is signed
  in, the app asks the account server how the account's keys stand, as it
  starts and while something waits (`src/platform/account/watch.ts`), and
  Settings → Account asks for the names of the account's devices; and, where
  the keys are ready and sync wasn't switched off, the app sends the
  writing itself, locked on the device with keys the server never has, and
  asks for what the account's other devices sent, every 10 seconds while
  somebody is there and else every minute (`src/platform/sync/driver.ts`). Never
  send the provider's key anywhere else, or put it in the writing, a backup, an
  export, a log or an error message.

## Pull requests

Keep a pull request to one change. Say what a writer sees differently, which
checks you ran, and why any spec files were added by hand to `--affected`.
New libraries that the app ships need `npm run licenses` and an allowed
license (see [CONTRIBUTING.md](CONTRIBUTING.md#licensing)).
