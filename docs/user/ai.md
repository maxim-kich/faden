# AI proofreading

AI proofreading finds typos, spelling mistakes, small grammar slips (a
missing article, say), and slips in punctuation. It doesn't rewrite your
text, and it never changes formatting: Markdown such as `*`, `#`, a list's
marker or a link stays as you wrote it, even where it looks wrong.
It is off until you turn it on in Settings → AI.

You bring your own AI provider: [OpenRouter](https://openrouter.ai), which
passes requests on to many AI models with one key, or a service that speaks
the OpenAI API ("OpenAI-compatible"), or a model on your own computer. You
pay the provider for what you use; Faden doesn't charge for it and never
sees your text.

## Setting it up

Open Settings → AI and turn on **Use AI proofreading**. Until then Faden
shows no proofread button, and Settings → AI shows only this switch; it
asks no provider anything. Turned on, it stays on, on this device. Turn
it off to hide the buttons again. Faden keeps no keys while it is off, so
if you saved any, it asks first and then deletes them from this device;
your providers and their models stay, and suggestions already waiting
still show. On a device where AI was set up before the switch came, it
is on.

**Providers** comes next: each provider has a row that
opens and closes. Closed, a row shows its place in the order, the
provider's name, its model, and its state at the right: "In use" on the
first one in the order that is set up and didn't fail the last time it was
asked (a proofread still goes down the list from the top, passing over
one that fails), "Ready" on one set up and waiting its turn, "Not set
up", or what went wrong, such as "Key refused". An OpenRouter row also
shows what its key can still spend, such as "$4.50 left", once OpenRouter
has said: Faden asks it once, the first time the row is shown with a key
saved (or the key changes), and when you press **Connect**.

Open, a row has its name (which you can change), the address for an
OpenAI-compatible one, and the key. **Connect** shows only while the
provider isn't connected (no key yet, a key not checked, a failure, or a
change since the last check); Enter in the key field saves the key and
checks it. Once it has connected, the model shows, by its name with its id
beside it; a new provider already has a model, so Connect is enough. It
stays in sight after a later failure, and goes when you remove the key.
**Remove provider** is alone at the bottom.

- **Add provider** adds OpenRouter or an OpenAI-compatible provider, as
  many as you like: several OpenRouter keys, say. A new OpenRouter gets a
  name that tells it apart ("OpenRouter 2"). **Remove provider** removes
  one, and its key from this device.
- **Order**: a proofread goes to the first provider in the list that is
  set up. Drag a row by its handle to move it, or focus the handle and use
  the up and down arrow keys.
- **When one fails, the next takes over.** If the provider in use fails
  for a reason of its own (it refuses the key or has none, no credit, it
  doesn't have the model, it doesn't answer in time, or it can't be
  reached, is busy or broken after it has failed several times in a row),
  the same text goes to the next provider in
  the list that is set up, and the rest of that proofread stays with it.
  So your text may go to any provider in your list, in its order. While it
  runs, its note says "Proofreading with" the provider that took over; one
  that takes longer than usual says so. The note about the finished
  proofread says which one finished it, and the failed one's row
  says why it failed. A stop, or a reply cut off for being too long, doesn't
  move on. A change to the list applies from the next proofread; a
  provider you removed (or whose key or address you changed) is never
  used.

**Edits**, below the providers, is one choice for every provider:
**Approve**, the default, keeps the AI's edits waiting for your decision;
**Auto** lets the AI make its edits in your text straight away.

### OpenRouter

- **Key**: make a key at openrouter.ai and paste it here. It is hidden
  while you type. It is saved when you leave the field, press Enter or
  press **Connect**. Once saved, the field says "A key is saved"; the eye
  button shows it.
- **Connect** asks OpenRouter whether it accepts the key. If the key has a
  spending limit, the row says how much it can still spend, such as
  "$4.20 left". **Remove key**, under the field once a key is saved,
  deletes it from this device.
- **Model**: click it for OpenRouter's list, with a few small, fast and cheap
  models first under "Recommended". Type to search by name. The list holds
  only models that can answer in the form proofreading needs. A model that
  isn't listed can be typed: choose "Use “…”". The default is Gemma 4 26B
  (`google/gemma-4-26b-a4b-it`).

### OpenAI-compatible

Many AI services, and programs that run a model on your own computer, accept
requests in the shape of the OpenAI API. Their guides call this
"OpenAI-compatible" and give a "base URL".

- **Name**: what Faden calls it, on the screen and in its messages. Left
  empty, it is the address's host.
- **Address**: the base URL from the provider's guide, usually ending in
  `/v1`, such as `https://api.example.com/v1`. It has to start with
  `https://`; only a server on your own computer (`localhost` or
  `127.0.0.1`) can use `http://`. Changing it to another service (another
  host, port or scheme) removes the saved key, so the old one is never sent
  there: enter the new service's key.
- **Key (optional)**: the provider's key, if it needs one.
- **Connect** asks the provider for its list of models, with the key. It
  sends none of your writing. It checks that the address answers and that
  the key isn't refused. A provider without a list still connects; then
  you type the model's name. Many servers on your own computer answer
  whatever key is sent, so connecting doesn't always mean the key was
  checked. Until a model is chosen, the row says "Choose a model".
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
- **The whole page**: click **Proofreading** in the views card at the
  window's right edge; on a phone, the proofread button in the formatting
  bar at the bottom.

Settings → AI says which provider receives the text. Until a provider is
set up (a key for OpenRouter; an address and a model for an
OpenAI-compatible one), the buttons open Settings → AI instead and send
nothing. While a proofread can't start, its button is dimmed, and a screen
reader says why. If proofreading couldn't be loaded, the button says so on
hover; click it to try again.

While a proofread runs, a note beside the text says that an AI proofread
is in progress. While the whole page is being proofread, a soft moving shade
over it shows that too. You can go on writing: your edits are kept, and the
proofread's edits follow your text. You can cancel it from the note. The file panel shows a moving icon beside every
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
- If you selected only a web address or code, the note says there is
  nothing to proofread, and nothing is sent.

A correction that would make or change a web address is left out, and so
is one right next to a formatting mark, so that a proofread can never
change formatting. The one exception: a word spelled right in place of a
wrong one is offered next to `*` or `_`, and at the start or end of a
link's text, because that changes only letters. And a proofread can't always tell a slip from a word the
AI wrongly puts in place of a similar one: with **Auto**, such a word is
made like any other small correction, so read the edits it made.

A proofread in a file you have switched away from finishes there just the
same, and a dot beside the file in the file panel says so until you open
it. Its text from before is in History.

In a file not stored in Faden's own form, such as one just opened from
elsewhere, the visual editor and the Markdown source may write some lines
differently. Switching between them, opening another file, or the file
becoming one that only the Markdown source can show, keeps the suggestions
waiting on every line that reads exactly the same in both. A suggestion
on a line written differently is dropped, and the review says how many. A
proofread still running at that moment ends: nothing more is made, and a
note says so, with **Proofread again**.

## After a reload

Suggestions waiting for your decision are kept on this device until you
accept or reject each one, so they are back after a reload or when you
open Faden again. They are marked in the text; their list stays closed until
you click **Proofreading** in the views card, which shows how many wait.
Each comes back only onto the very line of text it was made for. If that line changed in any way while Faden was closed, or now
appears twice in the file, the suggestion is dropped, and one line says
how many were dropped. A proofread still running when you reload is gone,
and nothing is sent again; you can start it again. Notes about finished
proofreads aren't kept.

## Reviewing suggestions

With **Approve**, each suggestion is shown in your text without changing
it: only the letters that change are marked, those it would take out
struck through and those it would put in underlined, right where they go.
A space is shown with a small sign. Your text, what you copy, and what you
export stay as you wrote them until you accept.

- **In the text**: point at a suggestion, or put the cursor in it, and a
  small box says what kind of slip it is, with **Accept** and
  **Reject**. On a touch screen, tap it. From the keyboard, Tab from the
  text reaches the box's buttons. Escape closes the box until the cursor
  leaves that suggestion.
- **Beside the text**: a card lists every suggestion, one line each, as
  its changed letters with a coloured dot for its kind (spelling, grammar
  or punctuation; pointing at the dot names it). It
  says where you are ("3 of 7"); the arrows go to the previous and next
  one, and the text scrolls to it. The current one opens: its kind in
  words, and **Accept** and **Reject**. Click another
  to open it and go to it in the text. Pointing at a suggestion in the
  card marks it in the text, and pointing at one in the text marks it in
  the card. The card stays in view while you scroll, its list scrolling
  inside it, with **Accept all** and **Reject all** always at its foot.
- **From the keyboard**: Tab reaches the card; the up and down arrows go
  between its suggestions, Enter opens one, and Escape goes back to your
  text.
- **Hide for now** (–) folds the card to a small tab that says how many
  suggestions wait; the marks stay in the text. Click the tab to open the
  card again. The suggestions are still there after a reload.
- **Beside a comment**: while a comment is open, the review steps aside
  and returns when you close the comment.
- **When the visual editor can't make some**: where Faden can't be sure
  of a suggestion's place in the visual editor (a stray `*` makes the
  paragraph read differently, say), it isn't drawn in the text and its
  dot in the card is hollow. The foot says how many can only be made in
  the Markdown source, with **Open** to go there; the review stays open,
  and every suggestion still waiting after the switch can be made there. When none can be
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
  **Reject all** drops them all. If the editor can't take the edits yet
  (while a character is being composed, say), the card says "Applying…"
  until they are made.

When none is left, the card says how many you accepted and rejected, and
what became of the rest: suggestions whose words you changed go away, and
an edit that couldn't be placed exactly in your text isn't made. If you
decided none of them, it says whether your text changed. After
**Accept all** it also offers Undo. A note that only says what came of a
proofread goes by itself after a few seconds, a little later when it
offers Undo, unless you point at it or move into it; once it has gone, Undo
in the editor or History still takes the edits back. A failure, or a note
with Try again or History, stays until you close it.

You can go on writing while suggestions wait. A suggestion whose words
you change goes away; the others stay where they are. While suggestions
wait on some text, it can't be proofread again; the buttons say why.

They work the same in the Markdown source view. Suggestions in a file you
switch away from wait there: a dot in the file panel marks the file, and
the review is back when you open it. On a phone, the card sits at the
bottom of the screen, above the formatting bar, while its text is in view.

## What is sent where

- Nothing is sent until you start a proofread, press **Connect** or open
  the list of models, with one exception: the first time Settings → AI
  shows a saved OpenRouter key while Faden is open, it asks OpenRouter
  whether that key works and how much it can still spend, and loads
  OpenRouter's list of models. None of these sends any writing: for
  OpenRouter, the key check sends only the key, and its list of models is
  asked without the key; an OpenAI-compatible provider's list is asked with
  its key.
- When you start a proofread, the text goes from this device straight to
  the provider in use. If that one fails, it goes to the next provider in
  your list, and so on; only to providers you added. For a selection, the
  paragraphs it is in are sent; only the selected text is changed. The text
  is read once, sent as numbered sentences. A request is sent again only
  when it failed for a passing reason or its answer came back unchanged (at
  most twice more), or when its reply was cut off: then its paragraphs are
  sent again in two halves.
- With OpenRouter, Faden asks it to use only providers that don't keep or
  train on what they are sent. With another provider, Faden can't promise
  anything about what it keeps: its own terms apply.
- Faden sends the key and the text only to the address you entered, and
  never follows a redirect to another one.
- Suggestions waiting for your decision are kept on this device only,
  with the lines of your text they are in, apart from your writing: they
  aren't part of your backups or exports. Deleting a file deletes its
  suggestions.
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
