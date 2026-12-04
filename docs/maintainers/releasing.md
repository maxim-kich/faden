# Releasing the desktop app

The desktop app has its own version, in `package.json` (`version`). The web
app's version is separate: see [deploying the web app](deploying-web.md).

## Steps

1. On `main`, after a passing `npm run check`, raise `version` in
   `package.json` (and `package-lock.json`, with
   `npm version <new> --no-git-tag-version`) in a pull request.
2. Once that is merged, tag the merge commit and push the tag:

   ```sh
   git switch main && git pull
   git tag v0.2.0
   git push origin v0.2.0
   ```

3. The **Release desktop app** workflow (`.github/workflows/release-desktop.yml`)
   starts on the tag. On Linux, macOS and Windows it runs the unit tests and
   the desktop tests, packages the app, and attaches the packages to a
   **draft** release for the tag.
4. Open the draft on the repository's Releases page, check that every
   package is there, write what changed for writers, and publish it.

The workflow can also be started by hand from the Actions tab. Without a
tag, it only packages the app and keeps the packages as workflow artifacts
for 14 days; it creates no release.

## What the packages are

- Linux: AppImage, `.deb` and `.zip`.
- macOS: `.dmg` and `.zip`, for Intel and Apple silicon.
- Windows: an installer (`.exe`) and `.zip`.

The packages are not code-signed or notarised. Signing needs certificates
and secrets that the workflow doesn't have yet. Say so in each release's
notes. What people who download one see the first time:

- **macOS** refuses to open the app, with a message that Apple could not
  check it for malicious software. To open it anyway: try to open it once,
  then System Settings → Privacy & Security → **Open Anyway**, and confirm.
- **Windows** shows "Windows protected your PC" (SmartScreen). Choose **More
  info**, then **Run anyway**.
- **Linux** shows no warning. An AppImage needs to be made executable first
  (`chmod +x Faden-*.AppImage`).

Each package keeps Electron's license (`LICENSE.electron.txt`) and the
licenses of Chromium and its components (`LICENSES.chromium.html`): on Linux
and Windows next to the Faden program, on macOS in
`Faden.app/Contents/Resources`. Faden's own license and the third-party
notices are in the app, under Settings → About → **Show licenses**.

## Before a release

- Run the desktop app from the packaged build (`npm run desktop:dir`, then
  open the app in `release/`) and check that existing writing opens: a data
  folder from the previous release must open with its writing.
- If a library changed, `npm run licenses` must have been run (the build
  fails otherwise), and the About section's licenses must show it.
