# AI proofreading

AI proofreading finds typos, spelling mistakes, small grammar slips (a
missing article, say), and slips in punctuation and
formatting. It doesn't rewrite your text. Settings → AI is where you set it
up.

You bring your own key. Faden uses [OpenRouter](https://openrouter.ai), a
service that passes requests on to many AI models. You pay OpenRouter for
what you use; Faden doesn't charge for it and never sees your text.

## Setting it up

Open Settings → AI.

- **OpenRouter key**: make a key at openrouter.ai and paste it here. It is
  hidden while you type; the eye button shows it. **Check key** asks
  OpenRouter whether it accepts the key and, if the key has a spending
  limit, how much it can still spend. **Remove key** deletes it from this
  device.
- **Model**: the OpenRouter model that proofreads. Small, fast models suit
  proofreading. Left empty, it is `anthropic/claude-haiku-5.5`.
- **Edits**: **Approve**, the default, keeps the AI's edits waiting for
  your decision. **Auto** lets the AI make its edits in your text straight
  away.

## Proofreading

- **Part of the text**: select it. The proofread button appears beside the
  selection, below the comment button if comments are on. Click it.
- **The whole page**: click the proofread button in the formatting bar at
  the bottom.
- **From the keyboard**: Ctrl+Alt+P (⌘⌥P on a Mac) proofreads the
  selected text, or the whole page when nothing is selected, in the visual
  editor and in the Markdown source. Settings → Keybindings can change it.

Settings → AI says which service receives the text. Without a key, the
buttons and the shortcut open Settings → AI instead and send nothing. A
proofread that can't start says why: on hover over a button, and beside the
text for the shortcut.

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

- Nothing is sent until you start a proofread. **Check key** sends only the
  key. A proofread you started that a reload cut short goes on when Faden
  opens again, and sends only the parts not yet proofread.
- When you start a proofread, the text goes from this device straight to
  OpenRouter, which passes it to the model you chose. For a selection, the
  paragraphs it is in are sent; only the selected text is changed. Faden asks OpenRouter
  to use only providers that don't keep or train on what they are sent.
- The key and these settings are kept on this device only, in this browser
  or in the desktop app. They aren't part of your writing, your backups or
  your exports, so a backup you pass on doesn't pass on your key. On another
  device, add the key again.
- While a proofread runs, its suggestions wait, or its note is shown,
  this device also keeps the suggested corrections with the words they
  replace, the note, and a fingerprint of the file's text as you last
  left it (not the text), so Faden can tell whether it changed. They go when you decide the
  suggestions, cancel the proofread, dismiss the note or delete the
  file, and otherwise after 30 days in which Faden didn't open them. None
  of this is part of your writing, backups, exports or History, and the
  key is never kept with it.
