# Dictation

Speak, and your words go into the page. Everything happens on your device:
neither your voice nor your words are sent anywhere, and no sound is kept.
It is off until you turn it on.

## Setting it up

1. Open Settings → Dictation and turn on **Use dictation**.
2. Press **Download** beside your language. It is 30 to 40 MB, once. Some
   languages come together, such as English, Ukrainian and Russian. From then
   on dictation works without a connection.
3. Press the microphone beside the page. The first time, your browser or
   system asks whether Faden may use the microphone: allow it.

If a download fails, Settings says why, with **Try again**. When there is no
room on the device, free some space first.

## Speaking

- Words appear as you speak and may still change for a moment. When they
  settle, they are ordinary text.
- **Accept** keeps what you said. The last words may be put right a moment
  later; you can type on meanwhile.
- **Decline** takes out all you said since you last accepted.
- Select words before you speak, and the new ones take their place.
- Put the cursor somewhere else while you speak, and you can correct
  something there: your spoken words still go where they were going.
  **Dictate from the caret** moves them to the cursor.
- If you open another file or view before the last words have come, the words
  stay as you saw them. What wasn't on the page yet is lost.

In a Scroll it is the same, and what you say is saved in the file you say it
in. Words selected in one file are replaced; with a selection across files
nothing is, and the new words come at its end.

It works in Markdown too, in a file and in a Scroll. Words go in as if you had
typed them, behind a line's `#`, `-` or `>`, and never into a link's address.
Enter does there what it does when you type: in a list, the next item.

## Languages

Settings → Dictation → **Languages** lists the ones you switch between, each
with its size. It starts with English and Ukrainian.

- **The order is yours.** Dictation starts in the first language, and they are
  shown in this order while you speak. Drag one by the handle on its left, or
  use the handle's up and down arrow keys.
- **Add language** downloads another; those in one download stand together
  there.
- **The cross** takes one off the list and deletes its file, unless another
  language in your list needs that file. You can remove them all: the
  microphone then offers to add one.

The few megabytes of the program that recognises speech stay until you clear
the site's data in your browser. That removes your writing too, so make a
backup first.

The languages aren't part of your writing, your backups or your exports.

## Where it doesn't work

Some browsers lack something dictation needs, and some private windows keep no
files. Settings → Dictation then says that it doesn't work in this browser.

Speech is recognised by [tinyasr](https://github.com/dkaraush/tinyasr), free
software under the GPL: see [its license and source](../../speech/README.md).
