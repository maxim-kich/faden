# Encryption

How writing is locked before it leaves a device, so that a server can carry
it between a writer's own devices without being able to read it.

**No writing is sent yet.** There is no sync, and accounts are behind a flag
that is off. Where it is on, the first device makes the account key and its
first recovery key (`src/platform/account/keys.ts`), and hands the key to
another device (`adding.ts` there, with its screens in
`src/ui/account/Adding.tsx`). The recovery key opens it without one
(`UseKey.tsx` there). What sends an item (`connection.ts` there, and
`src/platform/sync/`) and the rest of `src/keys/` are tested and not called by
the app. This page says exactly what it does, so that anybody can check it, or
write their own.

## What it does, and what it doesn't

- Everything is locked on the device with keys the server never gets. It
  gets only locked bytes.
- A locked file opens only as that file and as that version. The server
  can't change a text, make one up, or pass off one file as another or an old
  version as a newer one.
- That something was deleted is locked in the same way. The server can't
  invent a deletion.
- If every device and the recovery key are lost, nobody can open the writing,
  Faden's makers included.

**What the server still sees:**

- How many items there are, how big each is once locked, its version number,
  when it was saved, and which were deleted. From that it can guess when and
  how much somebody writes, and often which items are files and which are
  versions of them. It can also guess which one is the folder list, because
  that changes so often, and probably which are the settings and the words of
  each device.
- It is not told titles, texts, comments, names of versions, or what kind of
  thing an item is.

**What a dishonest server could still do,** without reading anything:

- Leave something out, or show a new device an old state.
- Give two devices two different versions under the same number, if both
  devices made one.
- Use something a device sent and the server said it refused: a version of a
  text, or a deletion the device has since taken back. It stays validly
  locked.
- Claim that it was restored from a backup, so that devices compare
  everything anew.
- Keep an old locked account key and give it to somebody who has the recovery
  key it was made with. See [below](#the-recovery-key): a new recovery key
  doesn't cancel an old one.
- Not tell a device that the writer has started over with new keys.
- Guess the six digits while a device is being added: three times for each press
  of Add a device or Add this device, which is 3 in a million for each press, so
  6 if each was pressed once. See [below](#adding-a-device).
- Pretend to be a device being added, and send the writer six digits by email
  or message, hoping they are typed in. The digits to type stand only on the
  new device's own screen. Whoever types others hands over the key.
- Ask the writer for the digits that the new device shows. Whoever learns them
  in time, and controls the server or is signed in to the account, can get the
  key, or give the new device another one.

**Two limits no encryption removes:**

- The web app comes from a server. Whoever controls that server could serve
  a changed app that reads the writing. The code is public.
- On the device itself, the writing and the key aren't locked. The device's
  own lock protects them.

## Building blocks

Only the browser's own cryptography (Web Crypto) is used, no library:
AES-256-GCM, HKDF-SHA-256, HMAC-SHA-256, SHA-256 and ECDH on P-256. Adding a
device needs two steps more on that curve, in `src/keys/inner/cpace.ts`.

- **Numbers** are big-endian: `u8`, `u32`, `u64` are 1, 4 and 8 bytes. A
  version number is a `u64` from 1 to 2^53 - 1.
- **Text** is UTF-8. Text with half a surrogate pair is refused, and so are
  bytes that aren't UTF-8. A byte order mark is a character like any other.
- **`F(a, b, …)`** is each field's length as `u32` followed by its bytes, so
  that no two lists of fields give the same bytes. Labels such as
  `faden/item/1` are ASCII.
- **HKDF** takes a label as `info` (its bytes alone) and 32 zero bytes as
  salt, unless a salt is named.
- **A box** is 12 random bytes (the nonce, new each time), the locked bytes,
  and the 16-byte tag of AES-256-GCM. What it is _bound to_ is the additional
  data: not in the box, but it opens only with the same.

Lengths are exact: missing or extra bytes are refused.

## Keys

| Key                           | Made from                                   | Size     |
| ----------------------------- | ------------------------------------------- | -------- |
| Account key                   | random                                      | 32 bytes |
| Key set, the account key's id | HKDF(account key, `faden/key-set/1`)        | 16 bytes |
| Id key                        | HKDF(account key, `faden/item-id/1`)        | 32 bytes |
| Lock for item keys            | HKDF(account key, `faden/item-key/1`)       | 32 bytes |
| Proof for the server          | HKDF(account key, `faden/server-proof/1`)   | 32 bytes |
| Proof key                     | HKDF(account key, `faden/recovery-proof/1`) | 32 bytes |
| Item key, one for each item   | random                                      | 32 bytes |
| Recovery key                  | random                                      | 16 bytes |
| Lock for the account key      | HKDF(recovery key, `faden/recovery/1`)      | 32 bytes |

The server knows the key set, is shown the proof for the server, and gets
nothing else in this table. Recovery keys and account keys are random and not
chosen by a person, so no slow password function is needed.

**The proof for the server** shows it that a device has the account key. A
device that is signed in but doesn't have the key can't make it. So it can't
replace the locked account key, change any item, or answer when a device is
added. It can still sign devices out, start adding a device, and delete the
account. The server keeps only the SHA-256
of the proof (of its 64 characters, `0-9a-f`), which can't be used in its
place. None of the other keys can be worked out from the proof.

- A device works it out when it is needed. It never stores it, and sends it
  only to Faden's own server, over HTTPS and in the body or a header of a
  request, never in an address.
- The proof isn't new for each request. Somebody who has seen it and is signed
  in as well can overwrite what the server holds. They can't read it, or make
  anything the writer's devices accept.
- It changes only with the account key.
- It proves nothing to the writer's devices. They trust only what opens with
  their own keys.

## Items

An item is a file, a version of a file, the folder list, the settings, or the
words written on a device. An account has one folder list, one item of settings,
and one item of words for each device. The server knows an item by an id that
every device works out alike and that says nothing about it:

`id` = the first 16 bytes of HMAC-SHA-256(id key, `F(kind, part, …)`)

| Kind (`u8`) | Parts                                |
| ----------- | ------------------------------------ |
| 1, file     | the file's id                        |
| 2, version  | the file's id, then the version's id |
| 3, list     | none                                 |
| 4, settings | the word `settings`                  |
| 5, words    | the device's random name             |

A part is 1 to 1,000 bytes. As text, `id` and the key set are 32 characters,
`0-9a-f`.

The random name of a device is a random UUID, made for its words and used for
nothing else. It isn't the name people see. Two devices with one name would
share an item, and each would write over the other's words.

**A locked item key** is 61 bytes: format (`u8`, 1), then a box with the item
key, locked with the lock for item keys and bound to
`F("faden/item-key/1", key set, id)`. An item keeps its key for all versions.

**A locked item** is format (`u8`, 1), then a box locked with the item key and
bound to `F("faden/item/1", key set, id, version as u64)`. It has at most
10,000,000 bytes. In the box:

1. the kind (`u8`);
2. 0 if the item is there, 1 if it was deleted (`u8`);
3. how many parts follow (`u8`), and each part as in `F`;
4. the content: a JSON object in UTF-8, packed with DEFLATE without a header
   (`deflate-raw`), at most 64,000,000 bytes unpacked.

The content of a file is an object whose `id` is the file's id. That of a
version has the file's id as `file` and the version's as `revision.id`. That of
the folder list has three arrays: `folders`, `places` and `sends`. That of the
settings has an object `entries`, with a field for each
[setting](../maintainers/locked-files.md#the-settings). That of the words has
the device's random name as `device`, and an object `days`:
`{ "2026-12-30": { "words": 812, "goal": 500 }, … }`, without `goal` if there
was none. Each but, so far, that of the words also has a number `format`, 1 for
now, which [sync reads](../maintainers/locked-files.md#what-is-in-a-locked-file).
More than these ids, arrays and objects is left to sync and not checked here.

Only a file or a version can be deleted. A deletion has exactly three fields,
and none of them is the writer's text: `sends` (up to 20 ids of the last changes
the device knew of, each 1 to 64 characters `0-9A-Za-z-`), `at` (the time, as
`2026-12-28T14:20:00.000Z`) and `device` (the device's name, 1 to 200 bytes).

A kind of 6 or more, or 2 or more in the second place, comes from a newer
Faden: the item is left as it is.

**What a later Faden may change, and how an older one can tell:**

- A new setting in `entries`, or a new field in a day of the words, needs no
  new number. An app lets one through that it doesn't know.
- Any other new field in the content, also one beside `entries` or `days`,
  needs a new number as `format` in the content. An older app then says that
  the item is from a newer one, and stops.
- Leaving out or changing an id, `entries`, `days` or one of the list's arrays
  needs a new kind, a new number in the second place, or a new format in the
  first byte. An app checks these before it reads `format`, and would refuse
  the item as damaged. The same goes for a second item of settings (a new
  kind) and an item of words that can be deleted (a new number in the second
  place).

Browsers pack the same text into different bytes. So neither packed nor
locked bytes say whether two contents are equal, and every valid packing is
read.

## The recovery key

The recovery key is shown as 28 characters: its 16 bytes and the first 12 bits
of SHA-256(`F("faden/recovery-check/1", recovery key)`), five bits a
character, highest bits first, out of `0123456789ABCDEFGHJKMNPQRSTVWXYZ`, with
a hyphen after every fourth: `S34W-NJYC-SQ7C-ZM6H-TB9X-9NEP-TX1X`.

It may be typed with small letters, with `O` for 0 and `I` or `L` for 1.
Between the characters, these are skipped:

- spaces and line breaks: U+0009 to U+000D, U+0020, U+00A0, U+2000 to U+200B,
  U+2028, U+2029, U+202F, U+2060, U+3000, U+FEFF;
- hyphens and dashes: U+002D, U+00AD, U+2010 to U+2015, U+2212, U+FE63, U+FF0D.

Any other character is refused, also one that only turns into a letter as a
capital (U+017F, U+212A). A typing mistake is noticed before anything is
tried; about one in 4,000 isn't, and then the key simply doesn't open
anything.

**The account key locked with it** is 97 bytes: format (`u8`, 1), its number
(`u32`, from 1), a box, and a proof.

- The box has the account key in it. It is locked with the lock for the
  account key and bound to `F("faden/recovery/1", key set, number)`.
- The proof is HMAC-SHA-256(proof key,
  `F("faden/recovery-proof/1", key set, the 65 bytes before the proof)`).

A new recovery key gets the next number, and a device never goes back to a
lower one. A device that is signed in has the account key but not the recovery
key, so it can't open the box; the proof tells it that the box was made by one
of the writer's devices. Without it, a server could put any bytes with a high
number in the place of the real ones and lock the writer out.

**A new recovery key doesn't cancel the old one.** The account key stays the
same. Somebody who has the old recovery key and the old 97 bytes still gets the
account key, and with it and the locked items reads everything, also what is
written later. If somebody else may have seen a recovery key, only starting
over with a new account key helps.

## What is refused, and why

The checks are made in this order, and the first that fails is the answer.

**A locked item key or item**

1. Its first byte is a higher format than this Faden knows: `newer-format`. It
   is 0, or there is none: `damaged`.
2. An item is longer than 10,000,000 bytes: `too-large`. It is shorter than a
   format and a box, or an item key isn't 61 bytes: `damaged`.
3. The box doesn't open with this key, key set, id and version: `cannot-open`.
4. The kind is 4 or more, or the second byte 2 or more: `newer-format`.
5. The kind is 0, it has the wrong number of parts, a part is empty, too long,
   cut off or not UTF-8, or it is a deleted folder list: `damaged`.
6. The id worked out from the kind and the parts isn't the one asked for:
   `damaged`.
7. The content unpacks to more than 64,000,000 bytes: `too-large`; unpacking
   stops there. It doesn't unpack, has bytes after its end, or isn't the JSON
   described above: `damaged`.

**A locked account key**

1. The format, as above. It isn't 97 bytes, or its number is 0: `damaged`.
2. With a recovery key, that key as it was typed: a character that never
   occurs, `code-character`; fewer or more than 28, `code-short` or
   `code-long`; the checksum doesn't fit, `code-mistyped`.
3. The box doesn't open: `cannot-open`. The account key in it has another key
   set: `damaged`.
4. The proof is wrong: `damaged`. A device that is signed in makes this check
   right after the first.

`cannot-open` means the wrong key or changed bytes; AES-GCM can't tell which.
The other errors are `not-available` (the browser has no Web Crypto, as on a
plain http address, or can't unpack), `bad-input` (a mistake in the code that
calls: a wrong id, number, name or content, or the key of another item),
`last-number` (no recovery key can follow number 2^32 - 1) and `failed` (the
browser couldn't do its part). There are no more, and an error says nothing but
its name.

## Adding a device

The account key gets from a device that has it (the old one) to a new one
through the server, which must not learn it. The new device shows six digits,
and the writer types them on the old one. That is all they have to do.

**The digits are a secret** that only the two devices and the writer know. With
CPace, a password-authenticated key exchange, both get the same key if the digits
were the same. Whoever stands between them without knowing the digits can guess
once in each run, learns only whether that guess was right, and has nothing to
try others on afterwards.

It is CPace as in
[draft-irtf-cfrg-cpace-21](https://datatracker.ietf.org/doc/draft-irtf-cfrg-cpace/21/),
with the suite `CPACE-P256_XMD:SHA-256_SSWU_NU_-SHA256`, the new device beginning
(`transcript_ir`), and these parts:

| In CPace | Here                                                                              |
| -------- | --------------------------------------------------------------------------------- |
| `PRS`    | The six digits, as ASCII                                                          |
| `CI`     | `F("faden/pair/2", account id)`. Each side uses the account id of its own sign-in |
| `sid`    | The session: 16 random bytes from the new device, others in each run              |
| `ADa`    | The name of the new device                                                        |
| `ADb`    | The key set                                                                       |

Every message starts with the protocol (`u8`, 2) and its type (`u8`):

| Type        | From | Then                                                                                      | Bytes     |
| ----------- | ---- | ----------------------------------------------------------------------------------------- | --------- |
| 1, begin    | new  | session (16), share (65), name (1 to 200)                                                 | 84 to 283 |
| 2, answer   | old  | key set (16), share (65)                                                                  | 83        |
| 3, proof    | new  | CPace's `Ta`: HMAC-SHA-256 of share and name, with a key from `ISK`                       | 34        |
| 4, handover | old  | a box with the account key (32) and the number of its newest recovery key (`u32`, from 1) | 66        |

- **The digits** are 8 random bytes as a number, modulo 1,000,000, with leading
  zeros. They stay the same for as long as the new device shows them.
- **Key pairs** are P-256 pairs, made for one run and never used again. Shares
  are uncompressed points.
- **A share** is the generator times the private key. Web Crypto gives only its x
  coordinate. Two points have that, and both give the same key; the one with the
  even y is sent, and either is taken.
- **The box** is locked with HKDF(`ISK`, `faden/pair-key/2`) and bound to
  `F("faden/pair-key/2", session)`.

The old device hands over the key only after the proof fits. So it knows by
itself whether the digits were right. The new device gives out the key it got
only if the box opens, which shows that the digits were typed where it was
locked, and if the key belongs to the key set it was told.

**Wrong digits** end the run. The old device says so, and the new one begins
another, with the same digits. Each side takes part in three runs at most and
counts them itself, as the server may be the one who guesses. A run counts for
the old device once digits are typed for it, and for the new one once it got an
answer.

**Why six digits are enough.** A guess is right once in a million. There are at
most three on each side for a press of the writer's, and each wrong one shows as
a failed try. That holds only while these rules do:

- A pairing starts only by a press, and one that ended never goes on.
- Digits typed once are used in one run only.
- The same message again gets the same reply. The same type with other bytes,
  a message out of order, or a wrong one ends the pairing. Only the first message
  may be another one, as long as no digits were typed for it: the new device may
  have started again.
- Three runs end it, and so do ten minutes on either device's own clock.
- Nobody else learns the digits while they count.

**What takes its time.** Everything with a private key is the browser's. Only the
step from the digits to a point is worked out in JavaScript, and the time that
takes may depend on them. It is done once for each run, takes less than a
millisecond, and the digits are worthless once the pairing is over.

**What each side does with a message or a press,** in this order:

1. The pairing has ended: it stays ended, for the same reason.
2. Ten minutes or more since this side's start, or a time before the last one
   seen: it ends, `late`.
3. The message is the same, byte for byte, as one taken before in this run: the
   same reply again, and nothing changes.
4. The protocol is higher: it ends, `newer-format`. It is lower, or there is no
   type: `changed`.
5. A message of this type was taken before in this run: it ends, `changed`, but
   for the first one as above. It isn't the type that comes next:
   `out-of-order`.
6. It has the wrong length, a point that isn't on the curve or is written in
   another way, a name that isn't text, doesn't open, or holds something else
   than described: it ends, `changed`. A proof that doesn't fit is wrong digits.

Digits typed while there is no run for them are answered "not yet" and change
nothing. Neither that nor an entry that isn't six digits counts as a try. The
separators of the recovery key may stand between the digits. The third wrong
entry ends it, `wrong-digits`, and so does the writer or closing the page,
`stopped`. Once the new device has the key its side is over too, `done`. If the
browser can't do its part, that side ends with `failed`. There are no other
reasons.

"Added" on the old device means that it handed the key over, not that it
arrived.

**What the code around it has to do.** The two sides can't see to these
themselves. `adding.ts` sees to those about the server, the time and the
account; a press, a look and the words are the screens':

- Keep the digits on the screen and nowhere else: not in the page's title, a
  request, a log or an error.
- Say beside them to type them only into Faden on the other device, and to tell
  them to nobody.
- Start a side only when the writer presses the button for it. Each new device
  needs a new press and a new pairing on the old one.
- Show the digits once the first message has reached the server, and keep what is
  typed before the old device has it. This isn't for security.
- Never go back to an earlier screen because a reply came again.
- After wrong digits, the old device stops the pairing on the server. The new one
  takes a pairing that is gone after its proof for that, and begins another run.
  It can't tell them from a writer who stopped on the old device just then: its
  digits stay on the screen, and count as often as there are tries left.
- Keep the handover, and send the same bytes again until the server has it. The
  old device gives it out only once.
- Stop the pairing when the writer cancels, when the page is left,
  and after ten minutes, also if the start is still under way then.
- Take the account id from the device's own sign-in, the time from its own
  clock, and as the locked account key the newest one the device has stored.
- Treat the new device's name as something the server may have written: plain
  text, on one line, set apart from the words around it.
- Say on the new device, where it wasn't added, that somebody else may have used
  the digits if the other device says it was. Signing that device out ends what
  it can get from the server; it makes no new keys, and what it has it keeps.
- Say on the old device that the digits to type stand only on the new device's
  screen, and never come by email or message.

## Formats don't change

Once somebody's writing is locked in a format, it has to open for good. So:

- The first byte of everything locked is its format. A device that meets a
  higher number than it knows says so and never writes over it.
- Anything an older Faden would misread or drop, a new field in the JSON
  included, gets a new number. Only a new setting and a new field in a day of
  the words don't need one. [Items](#items) says which number it is.
- The messages for adding a device live for ten minutes and are kept nowhere.
  They can change, but both devices then need a Faden that knows the change. They
  did once, before anybody had an account: protocol 1 is no longer spoken.
- The labels of the key set, the id and the proof for the server stay the same
  in every format. Otherwise each file would be there twice, and the server
  would take nothing more for the account.

## Checking it

`tests/keys-examples.py` is a second implementation, in Python, of what this
page describes. It makes the examples in `tests/keys-examples.json`, and
`src/keys/` must give the same bytes. The cases in `tests/keys-cases.js` and
`tests/keys-pairing-cases.js` run
in Node and, as browsers have cryptography of their own, in Chromium, Firefox
and WebKit. They also hold three published sets of test vectors, change every
byte once, and try what a dishonest server might.

```sh
pip install cryptography
python3 tests/keys-examples.py    # do the kept examples still hold?
node --test tests/keys.test.js
```

An example that is kept is never made anew. A new format gets its own beside
it.

Found a mistake? [SECURITY.md](../../SECURITY.md) says how to report it.
