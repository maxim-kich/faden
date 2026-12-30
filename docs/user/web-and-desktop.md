# Web app or desktop app

Both are the same editor with the same features. They differ in where your
writing is kept and in a few details.

|                         | Web app                                      | Desktop app                                         |
| ----------------------- | -------------------------------------------- | --------------------------------------------------- |
| Where it runs           | https://writer.fdn.md, in your browser       | Linux, macOS and Windows                            |
| Where writing is saved  | In that browser, on that device              | In the app's data folder, on that computer          |
| Automatic backups       | No: make backups yourself                    | Yes, every 10 minutes while you write, newest three |
| Works without a network | Yes, after the first visit                   | Yes                                                 |
| Files on your computer  | Imported as copies                           | Opened files stay linked; save back with Ctrl+S     |
| PDF export              | Through the browser's print dialog           | Saved as a PDF file                                 |
| Updates                 | "Update available" when a new version is out | Install the new version                             |

## The web app

After one visit, the web app opens without a connection. Where your browser
supports it, Settings → About offers **Install**, which adds Faden to your
apps like a desktop program.

If the connection drops during that first visit, before Faden is kept on your
device, a window or view may not open. Faden then says that it couldn't be
opened. Your writing stays on the page; open the window again once you are
connected.

When a new version is out, an open Faden shows **Update available**. It never
reloads by itself: choose **Reload** when it suits you, and it saves your
writing first.

Your writing stays in the browser you wrote it in. A different browser, or
the same browser on another device, starts empty. A private window keeps
nothing after it closes.

## The desktop app

For now, build it from the source code: install Node 22.12 or newer, then
run `npm ci` and `npm run desktop` in the repository, or
`npm run desktop:package` to make an installer for your system in
`release/`. Ready-made packages will be on the
[releases page](https://github.com/maxim-kich/faden/releases) once there are
any. They are not code-signed, so macOS and Windows warn you the first time
you open one: see [releasing](../maintainers/releasing.md#what-the-packages-are).

The desktop app doesn't update itself. To update, install the new version
over the old one; your writing stays in the data folder.

## Moving between them

The web app and the desktop app don't share writing, and neither syncs
between devices. To move your writing, make a backup in one (Settings →
Storage and backup → **Back up**) and restore it in the other (**Restore**).
See [Where your writing is stored](storage-and-backups.md).
