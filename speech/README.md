# Dictation's files

Dictation turns speech into words with
[tinyasr](https://github.com/dkaraush/tinyasr), on the writer's device. The
engine and its languages are too large for this repository, so they stand
beside the app, at https://writer.fdn.md/speech/1/ and in a bucket on
Cloudflare. The app downloads the ones a writer asks for.

| File                                   | What it is                                                           | License          |
| -------------------------------------- | -------------------------------------------------------------------- | ---------------- |
| `tinyasr.wasm`, `tinyasr-relaxed.wasm` | The engine, built from tinyasr's source with `build-wasm.sh`         | GPL-3.0-or-later |
| `*.tzf.gz`                             | The languages, as tinyasr publishes them                             | GPL-3.0-or-later |
| `silero_vad.onnx.gz`                   | Silero VAD, which tells speech from silence, as tinyasr publishes it | MIT              |
| `LICENSE.txt`                          | The GPL's text, the same as `LICENSE` here                           |                  |
| `tinyasr-source.tar.gz`                | The engine's exact source, with `build-wasm.sh`                      | GPL-3.0-or-later |

All of it comes from tinyasr at commit
`39021c5372df3d311c9968583c60331e03ab097b`. The source is unchanged; the
archive leaves out tinyasr's own built files and models, and has the
`Cargo.lock` of our build. The size and SHA-256 of each file are in
[`src/platform/speech/manifest.json`](../src/platform/speech/manifest.json) and
[`scripts/speech-files.mjs`](../scripts/speech-files.mjs).

Who made what is in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

## Building the engine

Unpack `tinyasr-source.tar.gz`. With Rust 1.101.0 and its
`wasm32-unknown-unknown` target:

```sh
./build-wasm.sh tinyasr out
```

This gives the two engine files. They have the same size as ours; a few names
the compiler makes up inside differ with the folder they are built in.

## Having the files here

`speech/files/` is what `npm start` and `npm run dev` serve at `/speech/`. It
is ignored by git. Without it, dictation says that a language can't be
downloaded right now. To fill `speech/files/1/`:

- take the languages and `silero_vad.onnx.gz` from tinyasr's `models/` folder
  at the commit above;
- build the engine, or take it from https://writer.fdn.md/speech/1/ once it is
  there, with `LICENSE.txt` and `tinyasr-source.tar.gz`.

`npm run speech:check` says whether they are right.

## Changing a file

An address always gives the same bytes: browsers keep them for a year. So a
changed file needs the next number for all of them: `version` in the
manifest, and a folder of that name. Upload it before the app that asks for
it is deployed, and leave the old one in place for the apps still open. See
[Deploying the web app](../docs/maintainers/deploying-web.md#dictations-files).
