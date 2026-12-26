# Contributing to Faden

Thank you for helping. Faden is a small project with one maintainer, so a
little planning up front saves both of us time.

## What is welcome

- **Bug fixes and small improvements** (a clearer message, a missing
  keyboard shortcut, a test for something untested): open a pull request.
- **Bigger work** (a new feature, a change to how writing is saved, a new
  dependency, a large refactor): open an issue first and describe what you
  want to do. Wait for a reply before you write much code.
- **Bug reports**: use the bug report form. Say what you did, what you
  expected and what happened, and whether it was the web app or the desktop
  app.

Never attach real writing to an issue. If a bug needs a document to show
it, make a small one.

## Using AI tools

You may use AI tools to write code, tests or text. You must have run the
change yourself and understand every line of it, as you would for code you
typed. Saying that you used them is up to you.

## Setting up

You need Node 22.12 or newer (`.nvmrc` has the version).

```sh
npm ci
npm run dev
```

Then open http://localhost:5173. The development server reloads as you edit.

To try the desktop app: `npm run desktop`.

The browser tests need their browsers once:

```sh
npx playwright install --with-deps chromium firefox webkit
```

`--with-deps` installs system libraries, which needs admin rights on Linux.

## Checks

Run the smallest check that covers your change while you work. Before you
open a pull request, run formatting, lint, types, the unit tests, and the
browser specs that test what you changed, in Chromium. GitHub CI runs
everything else on the pull request.

| Command                             | What it runs                                                                                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                          | The unit tests (`tests/*.test.js`). One file: `node --test tests/goals.test.js`.                                                                               |
| `npm run lint`                      | Where code may reach: core, platform and screen code stay apart. See [the architecture](docs/development/architecture.md).                                     |
| `npm run check:quick -- --affected` | Formatting, lint, types and build, unit tests, then the size budget on that build, and the browser tests your change affects, in Chromium, Firefox and WebKit. |
| `npm run check`                     | Everything: all browser tests in all three browsers, and the desktop app's tests.                                                                              |

While you code, a single browser test in one browser is quickest:

```sh
npx playwright test --config playwright.web.config.ts --project=chromium goals -g "part of its title"
```

`--affected` picks the browser spec files from the files you changed since
your branch left `origin/main`, using the map in `tests/browser/affects.mjs`.
Every file in the repository needs a line in that map; a unit test fails
until a new file has one. If the map misses a spec, name it as well:
`npm run check:quick -- --affected goals settings`.

The quick check doesn't run the desktop tests. If you change `desktop/`, or
code the desktop app calls, also run `npm run build && npm run test:desktop`.

Formatting is Prettier's: `npx prettier --write <files>`.

[Testing and checks](docs/development/testing.md) has the details, including
how to write a browser test that doesn't flake.

## Pull requests

A pull request should:

- do one thing, and say what and why in plain words;
- say how you tested it, and which checks you ran;
- add or change tests for what it changes;
- describe what a writer sees differently, with a screenshot for a visible
  change;
- keep the existing exceptions in `eslint-suppressions.json` from growing.

Some things need extra care, because a mistake can lose someone's writing:

- Don't rename storage keys or change the saved format of a workspace or a
  backup.
- Don't change the desktop app's page address (`faden://app`), its name or
  its data folder.

If your change has to touch one of these, open an issue first.

## Licensing

By contributing, you agree that your contribution is released under the
[MIT license](LICENSE), like the rest of Faden.

If your change adds or updates a library that ends up in the app, run
`npm run licenses` and commit the updated `THIRD_PARTY_NOTICES.md`. The build
fails until you do. Libraries the app ships must be under `MIT`, `ISC`,
`BSD-2-Clause`, `BSD-3-Clause`, `Apache-2.0`, `BlueOak-1.0.0` or `0BSD`. An
`OR` of licenses needs one of these, an `AND` all of them. The one exception is
tinyasr, dictation's engine, under the GPL: it is named in
`scripts/licenses.mjs`, isn't part of the build, and `src/platform/speech/`
holds all that touches it, so another engine can take its place. See
[speech/README.md](speech/README.md).
