# Encryption

How writing is locked before it leaves a device, so that a server can carry
it between a writer's own devices without being able to read it.

**Nothing in Faden uses this yet.** There are no accounts and no sync; the
code in `src/keys/` is tested and not called by the app. This page says
exactly what it does, so that anybody can check it, or write their own.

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
  versions of them.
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

**Two limits no encryption removes:**

- The web app comes from a server. Whoever controls that server could serve
  a changed app that reads the writing. The code is public.
- On the device itself, the writing and the key aren't locked. The device's
  own lock protects them.

## Building blocks

Only the browser's own cryptography (Web Crypto) is used, no library:
AES-256-GCM, HKDF-SHA-256, HMAC-SHA-256 and SHA-256.

- **Numbers** are big-endian: `u8`, `u32`, `u64` are 1, 4 and 8 bytes. A
  version number is a `u64` from 1 to 2^53 - 1.
- **Text** is UTF-8. Text with half a surrogate pair is refused, and so are
  bytes that aren't UTF-8. A byte order mark is a character like any other.
- **`F(a, b, …)`** is each field's length as `u32` followed by its bytes, so
  that no two lists of fields give the same bytes. Labels such as
  `faden/item/1` are ASCII.
- **HKDF** takes a label as `info` (its bytes alone) and 32 zero bytes as
  salt.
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
| Proof key                     | HKDF(account key, `faden/recovery-proof/1`) | 32 bytes |
| Item key, one for each item   | random                                      | 32 bytes |
| Recovery key                  | random                                      | 16 bytes |
| Lock for the account key      | HKDF(recovery key, `faden/recovery/1`)      | 32 bytes |

The server knows the key set, and nothing else in this table. Recovery keys
and account keys are random and not chosen by a person, so no slow password
function is needed.

## Items

An item is a file or a version of a file. The server knows it by an id that
every device works out alike and that says nothing about it:

`id` = the first 16 bytes of HMAC-SHA-256(id key, `F(kind, part, …)`)

| Kind (`u8`) | Parts                                |
| ----------- | ------------------------------------ |
| 1, file     | the file's id                        |
| 2, version  | the file's id, then the version's id |

A part is 1 to 1,000 bytes. As text, `id` and the key set are 32 characters,
`0-9a-f`.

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
version has the file's id as `file` and the version's as `revision.id`. A
deletion has exactly three fields, and none of them is the writer's text:
`sends` (up to 20 ids of the last changes the device knew of, each 1 to 64
characters `0-9A-Za-z-`), `at` (the time, as `2026-12-28T14:20:00.000Z`) and
`device` (the device's name, 1 to 200 bytes).

A kind of 3 or more, or 2 or more in the second place, comes from a newer
Faden: the item is left as it is.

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
4. The kind is 3 or more, or the second byte 2 or more: `newer-format`.
5. The kind is 0, it has the wrong number of parts, or a part is empty, too
   long, cut off or not UTF-8: `damaged`.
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
calls: a wrong id, number, name or content, or the key of another item) and
`last-number` (no recovery key can follow number 2^32 - 1). There are no more,
and an error says nothing but its name.

## Formats don't change

Once somebody's writing is locked in a format, it has to open for good. So:

- The first byte of everything locked is its format. A device that meets a
  higher number than it knows says so and never writes over it.
- Anything an older Faden would misread or drop, a new field in the JSON
  included, gets a new number.
- The labels of the key set and the id stay the same in every format.
  Otherwise each file would be there twice.

## Checking it

`tests/keys-examples.py` is a second implementation, in Python, of what this
page describes. It makes the examples in `tests/keys-examples.json`, and
`src/keys/` must give the same bytes. The cases in `tests/keys-cases.js` run
in Node and, as browsers have cryptography of their own, in Chromium, Firefox
and WebKit. They also hold two published sets of test vectors, change every
byte once, and try what a dishonest server might.

```sh
pip install cryptography
python3 tests/keys-examples.py    # do the kept examples still hold?
node --test tests/keys.test.js
```

An example that is kept is never made anew. A new format gets its own beside
it.

Found a mistake? [SECURITY.md](../../SECURITY.md) says how to report it.
