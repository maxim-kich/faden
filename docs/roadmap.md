# Roadmap

Where Faden is going, in the order it will be built, and the decisions
already made. Agreed on 2026-12-06. Nothing here is built unless the
[user guide](user/README.md) describes it.

This is a plan, not a promise of dates. When a decision changes, change it
here in the same pull request.

## The promise that must hold at every stage

**Faden cannot read what you write.** Writing is encrypted on the device
before it goes anywhere. The server stores and passes on what it cannot
open. No stage below adds a way for the server to hold readable writing.

The promise is about Faden and its server. When the writer starts an AI
action, such as a proofread, the text it concerns goes in readable form
straight from their device to the AI provider they set up, never through
Faden.

Until Stage 2 ships, the present promise also holds: no accounts and no
server that holds your text.

## Stage 1: before any server

1. **AI that only suggests.** Proofreading arrives as changes the writer
   accepts or rejects, one by one. AI writes into the text directly only
   when the writer chooses Auto in Settings → AI. Translating and editing
   come later (Stage 4).
2. **Dictation.** The writer speaks into the page and puts words right by
   hand while speaking.
3. **Versions in writers' words.** Named versions, compare, restore, and
   "try an alternative draft".
4. **Waitlist** on the website.

## Stage 2: accounts and private sync

5. **Accounts by invitation** from the waitlist, with the privacy notice
   and legal pages updated first.
6. **Encryption keys made on the device**, with a recovery key and a way to
   approve a new device from an old one.
7. **Sync between a person's own devices.**

## Stage 3: working with others

8. **Private share links** that the server cannot read.
9. **Comments** from other people on shared documents.
10. **Sharing with named people** who have accounts, with read, comment and
    edit roles.
11. **AI addressed in comments**, answering with suggestions.

## Stage 4: later

12. **AI that translates and edits**, as suggestions, like proofreading.
13. **Live editing together.**
14. **Team collaboration built on versions**: reviewing and merging a
    collaborator's draft.
15. **More ways to sign in**: passkeys, Apple, Facebook, X.

## Decisions

### AI

- The writer decides how AI changes reach the text, in Settings → AI.
  Approve, the default: AI proposes and the writer decides; each change can
  be accepted or rejected on its own, and there is an "accept all". Auto,
  only by the writer's own choice: AI makes its changes in the text. No
  whole-paragraph rewrites unless asked for.
- The writer pays their own provider: their own API key (for OpenRouter
  or any service that speaks the OpenAI API, or none for a model on their
  own computer), an OpenRouter sign-in, or "Sign in with ChatGPT" in the
  desktop app. Faden does not pay for AI and runs no AI proxy.
- Requests go from the device straight to the provider the writer chose.
  Faden's server never sees the text. The app says which provider receives
  the text, and sends no writing in the background: the only requests it
  makes by itself are, when Settings → AI shows a saved OpenRouter key,
  one asking OpenRouter about that key and its credit, and OpenRouter's
  list of models.
- The key stays on the device. The other AI settings travel only between a
  writer's own devices, encrypted, once they have an account. Neither is
  ever part of the writing, a backup or an export.
- No sign-in with Claude or Gemini subscriptions: their terms forbid it for
  third-party apps.
- Build the suggestion layer and one internal "AI provider" interface
  first, so every way of getting access plugs into the same place.
- "Sign in with ChatGPT" was in preview and limited to open-source apps
  that run locally when this was written. Check OpenAI's current terms
  before building it.

### Dictation

- Speech stays on the device: it is turned into words there, and neither
  sound nor words are sent anywhere. The browser's own speech recognition
  isn't used, because it may send the sound to its maker.
- The engine is [tinyasr](https://github.com/dkaraush/tinyasr), under the GPL.
  Each language is a download of 30 to 40 MB that the writer asks for
  ([speech/](../speech/README.md)). It can be exchanged for another engine
  without touching the rest.
- It is offered to everyone, and off until the writer turns it on in
  Settings → Dictation; until then none of it is used, nothing is downloaded
  for it and no microphone is asked for.
- Words go straight into the page and are ordinary, saved writing from the
  moment they settle. The writer accepts what was said, or takes all of it
  out again.
- It works in a file and in a Scroll, where words stay in the file they were
  said in, both in the usual view and in Markdown. The rules are the same
  everywhere; only where words land follows the Markdown there.
- Its settings belong to the device. They are never part of the writing, a
  backup or an export.

### Versions

- Use writers' words: version, name this version, compare, restore, draft,
  suggest, review, accept, reject. Never: commit, branch, merge conflict,
  staging, rebase.
- Restore first saves the current text as a version, so nothing is lost.
- Merging someone's work looks like reviewing suggestions. When a writer's
  own devices both changed the same paragraph, the writer sees the two side
  by side and chooses.
- Faden keeps its own versions. No git underneath.

### Accounts and waitlist

- Sync and sharing are only for people with an account. There is no sync
  without one.
- Sign-in at launch: a code sent by email. Google comes soon after, then
  passkeys, Apple, Facebook and X. Apple sign-in is required before any App Store
  build.
- Sign-in only says who someone is. It never unlocks writing.
- The waitlist is Faden's own: a table, invite codes, a check against
  bots, and a confirmation email before any other email is sent
  (double opt-in).
- The server runs on Cloudflare, where the web app already is. Keep
  identity data in Faden's own database, not with a hosted sign-in service.
- Before accounts open: privacy notice, terms, legal notice (Impressum),
  agreements with every service that processes personal data, account
  deletion and data export, and a way to report a shared link.

### Encryption keys

- Each document has its own key. Text, title and comments are encrypted
  with it on the device.
- The first device makes one account key, which locks the document keys. It
  never leaves the writer's devices unencrypted.
- Sharing (Stage 3) needs a key pair for each person. It is made silently
  when sharing is built.
- The server stores only encrypted documents, and document keys locked with
  the account key or, for sharing, for a specific person.
- Sign-up shows one key screen: save the recovery key (download, print or
  password manager). Setup cannot finish without it.
- A new device shows six digits, and the writer types them on an existing
  one. Both devices work the digits out from their own keys, so the server
  can't put itself in between. Tapping Approve alone would trust the
  server. With no device left, the recovery key gets the writing back.
- There is no passphrase to remember, and no mode in which the server
  holds a key.
- All devices and the recovery key lost means the synced copy cannot be
  opened by anyone. Say this plainly at setup.
- A key problem never deletes local writing, and plain export always works.

### Sync

- The device is the truth. Sync copies; the app works fully offline.
- One sync engine in the core code, working in encrypted records with ids
  and version numbers. The server only stores and passes them on.
- The whole account travels: files, folders, comments, versions, goals and
  settings. Looks, dictation settings and AI keys stay on each device.
- Own-device sync sends whole encrypted documents with a version check.
  It needs no change to how documents are saved.
- Never overwrite or merge silently. When two devices changed different
  paragraphs, both changes are put together and the app says so. When both
  changed the same paragraph, the later one stands until the writer chooses.
  Both whole texts are saved as versions first.
- Deletions travel as markers, so an old device cannot bring a deleted
  document back. Deleted documents stay in a bin for 30 days.
- Each writer has 100 MB at the start, versions included.
- A device that meets a newer format than it knows stops syncing and says
  so, rather than risk damage.
- The app shows honest status: when it last synced, and when it could not.
- Test the engine by simulating many random orderings of two devices in
  unit tests, not by hand.

### Sharing and comments

- A share link carries the key after the `#`, which browsers never send to
  the server. The reader needs no account. Whoever has the link can read.
- Sharing with a named person locks the document key with their public key
  on the sharer's device.
- Keys decide who can read. The server decides who may write.
- Comments are a separate stream from the text, so "may comment but not
  edit" can be enforced without the server reading anything.
- Removing someone makes a new document key for what comes after. They
  keep what they already saw, and the app says so.
- Link previews in chat apps show only a generic card. That is accepted.
- A reported link can be switched off. Its content cannot be inspected.

### Live editing

- Comes last, and only when people ask for it. It is the one step that
  changes how a document is stored: a merge format (Yjs is the candidate)
  beside Markdown.
- Each change is encrypted on the device; the server orders and forwards
  the changes; devices merge them. Devices upload encrypted snapshots so
  the server can drop old changes.
- Until then, Markdown stays the saved format.

### Cost

- Nothing in Stages 1 to 3 costs money per user at the scale of the first
  100 testers on Cloudflare's free plan. Expect the $5 a month paid plan at
  roughly 1,000 users.
- Live editing is the cost that grows fastest, with hours edited together.
- Fixed yearly costs are for signing the desktop apps, and Apple's
  developer programme.

## Not planned

Decided against, at least for now. Don't build towards them.

- Publishing a document as a readable web page (the server would hold
  readable writing).
- Sync or backup through Google Drive or iCloud.
- Connecting the app to a folder on the device.
- Sync without an account: Tailscale, device pairing, or a server run by
  the user.
- AI paid for by Faden.
