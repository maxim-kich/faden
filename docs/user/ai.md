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

The buttons say on hover who receives the text. Without a key, they open
Settings → AI instead and send nothing.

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

## After a reload

Reloading the page, or closing Faden and opening it again, keeps your
proofreads:

- **Waiting suggestions** come back in the text and the card, in every
  file that had them, and the card's tally goes on where it was. Faden
  checks each one against your text as it is now: a suggestion whose
  words changed meanwhile (in another tab, on another device, by a
  restore from History or, in the desktop app, in the file itself) goes
  away and is counted as gone because the text changed. It is never
  shown or made.
- **A proofread in progress** goes on. The parts already answered aren't
  sent again; the rest are, once each. It goes on only if your key is
  still in Settings → AI, you are online, and the text of the parts left
  is as it was. Otherwise it ends with what it found, and the note says
  which parts weren't proofread and why. A proofread you cancelled stays
  cancelled. However often the page reloads, a proofread never makes
  more requests than it could have made in one go.
- **Notes** about finished proofreads come back until you dismiss them.
  Undo in a note doesn't survive a reload; the note then says the text
  from before is in History.

With Faden open in two tabs, each proofread belongs to the tab it runs
or waits in, and the other tab doesn't show it. Once that tab is closed,
the other tab takes it up the next time it loads.

## Reviewing suggestions

With **Approve**, each suggestion is shown in your text without changing
it: the words it would take out are struck through, and the words it
would put in follow, underlined. Your text, what you copy, and what you
export stay as you wrote them until you accept.

- **In the text**: point at a suggestion, or put the cursor in it, and a
  small box says what kind of slip it is and why, with **Accept** and
  **Reject**. On a touch screen, tap it. From the keyboard, Tab from the
  text reaches the box's buttons. Escape closes the box until the cursor
  leaves that suggestion.
- **Beside the text**: a card lists every suggestion, one line each, as
  `old → new` with its kind (spelling, typo, grammar, punctuation, formatting) and
  its own **Accept** and **Reject**. **Accept all** and **Reject all** are
  at the top. It says where you are ("Suggestion 3 of 7"); the arrows go
  to the previous and next one, and the text scrolls to it. The current
  one shows why it is suggested. Pointing at a suggestion in the card
  marks it in the text, and pointing at one in the text marks it in the
  card. Click one to go to it in the text. A long list scrolls inside the
  card.
- **When the visual editor can't make some**: where Faden can't be sure
  of a suggestion's place in the visual editor (a stray `*` makes the
  paragraph read differently, say, or the same paragraph appears twice),
  it isn't drawn in the text and the card says so. One such suggestion
  has a short line of its own; when there are several, the card says how
  many once, above the list, marks each with "source view only", and
  offers **Open in Markdown source**, where every suggestion can be made
  and the review stays open. Clicking such a suggestion goes to its
  paragraph and marks it for a moment.
- **Spaces**: a suggestion that only changes spaces shows a dot for each
  space, in the card and in the text, and says "Only spaces change."
- **Accept** makes that one edit. One Undo in the editor takes it back; the
  suggestion doesn't come back. **Reject** drops it and leaves your text
  as it is. An edit that can't be made exactly in the visual editor (a
  formatting fix in a passage with a comment, say) isn't made; the card
  says so, and the suggestion waits for you to accept it in the Markdown
  source view.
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
bottom of the screen while its text is in view.

The first edit you make in the visual editor to a file that came from
elsewhere (with `*` for lists or `_` for italic, say) writes the file in
Faden's own Markdown. Suggestions right beside what that changes no longer
fit and are dropped; the card says how many.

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
- While a proofread runs or its suggestions wait, this device also keeps
  the suggested corrections with the words they replace, and a copy of
  the file's text as it was proofread, so Faden can tell whether it
  changed. They go when you decide the suggestions, cancel the proofread
  or delete the file, and otherwise after 30 days in which Faden didn't
  open them. A note about a finished proofread keeps only what it says
  and where it is, until you dismiss it, and at most 30 days. None of
  this is part of your writing, backups, exports or History, and the key
  is never kept with it.
