# AI proofreading

AI proofreading finds typos, spelling mistakes, and slips in punctuation and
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
- With **Approve**, the note says how many suggestions there are, with
  **Accept all** and **Discard**.
- If it failed (the key was refused, the account is out of credit, there
  is no connection), the note says so, with **Try again** where that can
  help.

A proofread in a file you have switched away from finishes there just the
same, and a dot beside the file in the file panel says so until you open
it. Its text from before is in History. Running proofreads and waiting
suggestions aren't saved: reloading Faden drops them and leaves your text as
it is.

In a file not stored in Faden's own form, such as one just opened from
elsewhere, switching between the visual editor and the Markdown source can
end its proofreads: their suggestions are dropped and nothing more is made,
and a note says so, with **Proofread again**. Opening another file can do the
same to a proofread from the visual editor, and so can the file becoming one
that only the Markdown source can show.

## What is sent where

- Nothing is sent until you start a proofread. **Check key** sends only the
  key.
- When you start a proofread, the text goes from this device straight to
  OpenRouter, which passes it to the model you chose. For a selection, the
  paragraphs it is in are sent; only the selected text is changed. Faden asks OpenRouter
  to use only providers that don't keep or train on what they are sent.
- The key and these settings are kept on this device only, in this browser
  or in the desktop app. They aren't part of your writing, your backups or
  your exports, so a backup you pass on doesn't pass on your key. On another
  device, add the key again.
