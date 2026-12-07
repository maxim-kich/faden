# AI proofreading

AI proofreading finds typos, spelling mistakes, small grammar slips (a
missing article, say), and slips in punctuation and
formatting. It doesn't rewrite your text. Settings → AI is where you set it
up.

You bring your own AI provider: [OpenRouter](https://openrouter.ai), which
passes requests on to many AI models with one key, or a service that speaks
the OpenAI API ("OpenAI-compatible"), or a model on your own computer. You
pay the provider for what you use; Faden doesn't charge for it and never
sees your text.

## Setting it up

Open Settings → AI. **Edits** is one choice for every provider: **Approve**,
the default, keeps the AI's edits waiting for your decision; **Auto** lets
the AI make its edits in your text straight away.

Under **Providers**, each provider has a row that opens and closes. Closed,
it shows the provider's name, its state ("Connected", "Not checked yet",
"Not set up", or what went wrong, such as "Key refused"), its model, and
"In use" on the one that proofreads. Open, it has the provider's settings.

- **Add provider** adds OpenRouter (once) or an OpenAI-compatible provider
  (as many as you like). **Remove provider** removes one, and its key from
  this device.
- **Order**: the first provider in the list that is set up proofreads. Drag
  a row by its handle to move it, or focus the handle and use the up and
  down arrow keys, or use **Move up** and **Move down** inside it.
- If the provider in use fails for a reason of its own (a key it refuses,
  no credit, it can't be reached), the note about the failed proofread
  offers **Try with** the next provider that is set up. Your text goes to
  another provider only when you click that.

### OpenRouter

- **Key**: make a key at openrouter.ai and paste it here. It is hidden
  while you type. It is saved when you leave the field, press Enter or
  press **Connect**. Once saved, the field says "A key is saved"; the eye
  button shows it.
- **Connect** asks OpenRouter whether it accepts the key. If the key has a
  spending limit, it also says how much it can still spend, such as
  "$4.20 left on this key".
  **Remove key** deletes it from this device.
- **Model**: click it for OpenRouter's list, with a few small, fast and cheap
  models first under "Recommended". Type to search by name. The list holds
  only models that can answer in the form proofreading needs. A model that
  isn't listed can be typed: choose "Use “…”". The default is Claude Haiku
  5.5 (`anthropic/claude-haiku-5.5`).

### OpenAI-compatible

Many AI services, and programs that run a model on your own computer, accept
requests in the shape of the OpenAI API. Their guides call this
"OpenAI-compatible" and give a "base URL".

- **Name**: what Faden calls it, on the screen and in its messages. Left
  empty, it is the address's host.
- **Address**: the base URL from the provider's guide, usually ending in
  `/v1`, such as `https://api.example.com/v1`. It has to start with
  `https://`; only a server on your own computer (`localhost` or
  `127.0.0.1`) can use `http://`.
- **Key (optional)**: the provider's key, if it needs one.
- **Connect** asks the provider for its list of models, which says whether it
  can be reached. Many servers on your own computer answer whatever key is
  sent, so "Connected" doesn't always mean the key was checked.
- **Model**: choose from the provider's list, or type the model's name.

Services differ in what they understand. Faden asks for the answer's form
in the most exact way first. If the provider refuses that, the next try asks
in a simpler way, and Faden remembers what worked for that model until it
closes. These tries count toward the same limit on requests as any other
retry. Every answer is checked the same way, however it came, and an answer
in another form counts as unreadable, never as "no slips found". Some
models can't follow the form at all; the proofread then says the reply
couldn't be read, and another model is the way out. The first proofread
with a new provider or model may fail in part while Faden finds what the
provider accepts; **Try again** then works.

Many services don't accept requests from a web page. Then **Connect** says
that it couldn't reach the provider and that it may not accept requests
from a browser.

### Use a model on your own computer

A program that runs AI models on your computer and offers an
OpenAI-compatible server works too, with no key and no internet connection.

1. Start the program's server and note its address, such as
   `http://localhost:1234/v1`.
2. Allow requests from Faden in the program's settings, often called CORS
   or "allowed origins": add the address Faden runs at, `faden://app` for
   the desktop app or the web app's address.
3. In Settings → AI, choose **Add provider** → **OpenAI-compatible**, enter
   the address and press
   **Connect**. The browser may ask whether Faden may reach devices on your
   network or computer: allow it.
4. Choose a model.

Some browsers don't let a web page reach a server on your computer at all.
Then use another browser, or the desktop app.

Small local models may miss slips or answer in a form Faden can't read; a
larger one usually does better.

## Proofreading

- **Part of the text**: select it. The proofread button appears beside the
  selection, below the comment button if comments are on. Click it.
- **The whole page**: click the proofread button in the formatting bar at
  the bottom.
- **From the keyboard**: Ctrl+Alt+P (⌘⌥P on a Mac) proofreads the
  selected text, or the whole page when nothing is selected, in the visual
  editor and in the Markdown source. Settings → Keybindings can change it.

Settings → AI says which provider receives the text. Until a provider is
set up (a key for OpenRouter; an address and a model for an
OpenAI-compatible one), the buttons and the shortcut open Settings → AI
instead and send nothing. A proofread that can't start says why: on hover
over a button, and beside the text for the shortcut.

While a proofread runs, a line at the right side of its text and a soft
moving shade over its paragraphs show what is being proofread, and a note
beside it says that an AI proofread is in progress. You can go on writing:
your edits are kept, and the proofread's edits follow your text. You can
cancel it from the note. The file panel shows a moving icon beside every
file where a proofread runs, also when you have switched to another file.

Several proofreads can run at once, but never two on the same text. While
the whole page is being proofread, nothing else in it can start. A button
that can't start says why on hover.

When the answer arrives:

- With **Auto**, the edits are made, and the note says how many. One Undo
  in the editor takes them all back. **Undo** in the note does the same
  while the text is still as the edits left it, in the view that made
  them. Otherwise the note says that the text from before is in History,
  where you can bring it back. If nothing was wrong, it says "No slips
  found." A suggestion for words you changed while the proofread ran is
  left out, and so is one Faden can't place exactly; the note says how
  many.
- With **Approve**, the suggestions wait for your review. See
  [Reviewing suggestions](#reviewing-suggestions).
- If it failed (the key was refused, the account is out of credit, there
  is no connection), the note says so, with **Try again** where that can
  help.

A proofread in a file you have switched away from finishes there just the
same, and a dot beside the file in the file panel says so until you open
it. Its text from before is in History.

In a file not stored in Faden's own form, such as one just opened from
elsewhere, switching between the visual editor and the Markdown source can
end its proofreads: their suggestions are dropped and nothing more is made,
and a note says so, with **Proofread again**. Opening another file can do the
same to a proofread from the visual editor, and so can the file becoming one
that only the Markdown source can show.

## After a reload

Reloading the page, or closing Faden and opening it again, keeps your
proofreads:

- **Waiting suggestions** come back in the text and the card, in every
  file that had them, and the card's tally goes on where it was, but only
  where the file's text is exactly as it was when they were kept (spaces
  and line breaks at its very end aside). If the text changed at all
  meanwhile (in another tab, on another device, by a restore from History
  or, in the desktop app, in the file itself), they don't come back.
- **A proofread in progress** goes on, on the same condition, if you
  haven't changed the file at all since it started. The parts already
  answered aren't sent again; the rest are sent as in any proofread. It
  goes on only if the model it was started with (and, where you set one,
  the provider and its address) is still the one in Settings → AI, a key
  is still there if that provider needs one, and the provider can be
  reached (online, for one on the internet). If you changed the file
  since it started, what it found stays, nothing more is sent, and a note
  says it stopped at the reload, with **Proofread again**. Otherwise it
  ends with what it found, and the note says which parts weren't
  proofread and why. A proofread you cancelled stays cancelled.
  However often the page reloads, a proofread never makes more requests
  than it could have made in one go.
- **Notes** about finished proofreads come back until you dismiss them,
  on the same condition.
  Undo in a note doesn't survive a reload; the note then says the text
  from before is in History.
- In a file that isn't in Faden's own form yet, a proofread comes back
  only if the file opens in the same view as before (the visual editor
  or the Markdown source); in the other view it is gone, as switching
  views would have ended it.

With Faden open in two tabs, each proofread belongs to the tab it runs
or waits in, and the other tab doesn't show it. Once that tab is closed,
the other tab takes it up the next time it loads. A browser too old to
tell its tabs apart this way (without Web Locks) keeps nothing: there a
reload drops proofreads.

## Reviewing suggestions

With **Approve**, each suggestion is shown in your text without changing
it: only the letters that change are marked, those it would take out
struck through and those it would put in underlined, right where they go.
A space is shown with a small sign. Your text, what you copy, and what you
export stay as you wrote them until you accept.

- **In the text**: point at a suggestion, or put the cursor in it, and a
  small box says what kind of slip it is and why, with **Accept** and
  **Reject**. On a touch screen, tap it. From the keyboard, Tab from the
  text reaches the box's buttons. Escape closes the box until the cursor
  leaves that suggestion.
- **Beside the text**: a card lists every suggestion, one line each, as
  its changed letters with a coloured dot for its kind (spelling, typo,
  grammar, punctuation, formatting; pointing at the dot names it). It
  says where you are ("3 of 7"); the arrows go to the previous and next
  one, and the text scrolls to it. The current one opens: its kind in
  words, why it is suggested, and **Accept** and **Reject**. Click another
  to open it and go to it in the text. Pointing at a suggestion in the
  card marks it in the text, and pointing at one in the text marks it in
  the card. The card stays in view while you scroll, its list scrolling
  inside it, with **Accept all** and **Reject all** always at its foot.
- **From the keyboard**: Tab reaches the card; the up and down arrows go
  between its suggestions, Enter opens one, and Escape goes back to your
  text.
- **Hide for now** (–) folds the card to a small tab that says how many
  suggestions wait; the marks stay in the text. Click the tab to open the
  card again. Reloading Faden drops the suggestions, as before.
- **Beside a comment**: while a comment is open, the review steps aside
  and returns when you close the comment.
- **When the visual editor can't make some**: where Faden can't be sure
  of a suggestion's place in the visual editor (a stray `*` makes the
  paragraph read differently, say), it isn't drawn in the text and its
  dot in the card is hollow. The foot says how many can only be made in
  the Markdown source, with **Open** to go there; the review stays open
  (unless the file isn't in Faden's own form yet: then switching views
  ends it), and every suggestion can be made there. When none can be
  made here, the foot offers **Open in Markdown source** and **Reject
  all** only. **Why?** shows what Faden found, in text you can copy; it
  stays on your device.
- **Spaces**: a suggestion that only changes spaces shows a sign for each
  space, and says "Only spaces change."
- **Accept** makes that one edit. One Undo in the editor takes it back; the
  suggestion doesn't come back. **Reject** drops it and leaves your text
  as it is.
- **Accept all** makes every suggestion still waiting at once, and one
  Undo takes them all back. In the visual editor it leaves out any edit
  that can't be made there exactly, and the closing line says how many.
  **Reject all** drops them all.

When none is left, the card says how many you accepted and rejected, and
what became of the rest: suggestions whose words you changed go away, and
an edit that couldn't be placed exactly in your text isn't made. If you
decided none of them, it says whether your text changed. After
**Accept all** it also offers Undo.

You can go on writing while suggestions wait. A suggestion whose words
you change goes away; the others stay where they are. While suggestions
wait on some text, it can't be proofread again; the buttons say why.

They work the same in the Markdown source view. Suggestions in a file you
switch away from wait there: a dot in the file panel marks the file, and
the review is back when you open it. On a phone, the card sits at the
bottom of the screen, above the formatting bar, while its text is in view.

## What is sent where

- Nothing is sent until you start a proofread, press **Connect** or open
  the list of models. **Connect** and the list send no writing: for
  OpenRouter, **Connect** sends only the key, and its list of models is
  asked without the key; an OpenAI-compatible provider's list is asked with
  its key.
  A proofread you started that a reload cut short goes on when Faden opens
  again, and sends only the parts not yet proofread, but only to the same
  provider, address and model it started with, while that provider is
  still set up (with its key, if it needs one). A provider on your own
  computer needs no key and no internet connection. Otherwise it stops and
  sends nothing more.
- When you start a proofread, the text goes from this device straight to
  the provider in use. For a selection, the paragraphs it is in are sent;
  only the selected text is changed.
- With OpenRouter, Faden asks it to use only providers that don't keep or
  train on what they are sent. With another provider, Faden can't promise
  anything about what it keeps: its own terms apply.
- Faden sends the key and the text only to the address you entered, and
  never follows a redirect to another one.
- The keys and these settings are kept on this device only, in this browser
  or in the desktop app. They aren't part of your writing, your backups or
  your exports, so a backup you pass on doesn't pass on your key. On another
  device, add the key again.
- Keys are stored encrypted, so they aren't in plain text in the browser's
  storage, in a storage export, or in a casual look at its files. The
  browser keeps the key that decrypts them in the same place, so this
  doesn't protect against someone with a copy of the browser's data, and
  Faden itself can still read them, to send each to its provider. If the
  browser's data for Faden is partly cleared, a key can't be read any more:
  the provider says so, and you enter the key again. A browser that can't
  encrypt keys keeps them as plain text, and Settings → AI says so. If the browser
  doesn't let Faden save a key, Settings → AI says so, and the key is kept
  until Faden closes.
- While a proofread runs, its suggestions wait, or its note is shown,
  this device also keeps the suggested corrections with the words they
  replace, the note, and a fingerprint of the file's text as you last
  left it (not the text), so Faden can tell whether it changed. They go when you decide the
  suggestions, cancel the proofread, dismiss the note or delete the
  file, and otherwise after 30 days in which Faden didn't open them. None
  of this is part of your writing, backups, exports or History, and the
  key is never kept with it.
