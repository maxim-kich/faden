<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo/fdn-wordmark-inverse.svg">
    <img src="brand/logo/fdn-wordmark.svg" alt="Faden" height="56">
  </picture>
</p>

<p align="center">
  A simple editor for writers that keeps your writing on your own device.
</p>

<p align="center">
  <a href="https://writer.fdn.md">Open the web app</a> ·
  <a href="docs/user/web-and-desktop.md#the-desktop-app">The desktop app</a> ·
  <a href="docs/README.md">Documentation</a>
</p>

![Faden with its Welcome file open in focus mode](docs/images/screenshot.png)

Faden is German for "thread": the thread that runs through your writing.
There are no accounts and no server that holds your text. The web app saves
in your browser; the desktop app saves on your computer.

## What it does

- **A quiet editor.** Write in Markdown or in a visual editor, with a focus
  mode that fills the screen and keeps your line in the middle, and a word
  count.
- **Files and folders.** Keep a project in one place, search it, and drag
  files into the order you want.
- **Links between files**, written as ordinary Markdown links, which Faden
  updates when you rename or move a file.
- **Version history and backups.** Name the drafts you want to keep, compare
  and restore earlier versions, and save a full backup of your writing.
- **Export** one file or a whole folder to Word, PDF, EPUB, HTML or Markdown.

It also has writing goals, find and replace across all files, themes and your
own keyboard shortcuts. The [user guide](docs/user/README.md) explains each
part.

## Quick start

You need Node 22.12 or newer.

```sh
npm ci
npm run dev
```

Then open http://localhost:5173. `npm run desktop` builds the app and starts
the desktop version; `npm run desktop:package` makes installers for your
system in `release/`.

## Documentation

- [User guide](docs/user/README.md): files, links, import and export, where
  your writing is stored and how to back it up.
- [Development](docs/development/README.md): how the code is organised,
  tests and checks, the desktop app.
- [Maintainers](docs/maintainers/README.md): releasing the desktop app and
  deploying the web app.

## Contributing

Bug fixes and small improvements are welcome. For anything bigger, please
open an issue first. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to set
up, which checks to run and what a pull request needs.

Please report security problems privately, as [SECURITY.md](SECURITY.md)
describes, and follow the [code of conduct](CODE_OF_CONDUCT.md).

## License

Faden is released under the [MIT license](LICENSE). The libraries it ships
are listed with their licenses in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Dictation downloads
[tinyasr](https://github.com/dkaraush/tinyasr), which is under the GPL 3.0 or
later: a build of Faden with it inside is under the GPL as a whole, while
Faden's own code stays MIT ([more](speech/README.md)). The name and logo are not
covered by the license: see [TRADEMARK.md](TRADEMARK.md).

Who provides Faden, and what it does with personal data such as the
waitlist's names and emails, is in [PRIVACY.md](PRIVACY.md).
