# Locked files

The part of the web app's server that keeps the locked files of an account, so
that a writer's devices can exchange them: `/api/sync/*`
(`cloudflare/sync/`). **Nothing in the app uses it yet**, and until a site has a
bucket for it, every request answers `503`. It needs [accounts](accounts.md),
and uses their database.

Everything is [locked on the device](../development/encryption.md) before it is
sent. An **item** is a file, a version of a file, the folder list, the
settings or the words written on a device. The server isn't told which, and can
open none.

## What is kept

In the database (`cloudflare/migrations-accounts/0003_items.sql`), one row for
each item: its id, version and locked key, its size, when it was saved, and
whether it is there, deleted (then with the locked deletion) or emptied.

In the bucket:

| Name                            | What                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `site`                          | Which site the bucket belongs to, and how often it was restored: `{ "site": "staging", "restored": 0 }` |
| `deleted/{account}`             | [The mark](#deleting-an-account) of a deleted account                                                   |
| `files/{account}/{item}/{save}` | One locked file. `save` is random and new for each upload, so nothing is ever written over              |

Each locked file also carries its version, its locked key and `restored`, so that the
rows can be [made anew](#after-a-restore) from the bucket.

## What is in a locked file

JSON, in the form `src/sync/format.ts` names field by field for a file, a
version, the folder list and the settings. Each has **`format`: 1**.

- **An app takes in only what it knows whole.** A higher `format`, or a field it
  doesn't know, also inside a comment, a version or a folder: it leaves the item
  as it is, sends nothing in its place, and has to be updated first. If it
  dropped the field, its next change would take it away on every device.
- **So a new field needs a higher `format`**, and so does a new value that an
  older app would refuse. All of a writer's devices need the new app then. What
  isn't named there doesn't travel, and the build fails until a new field of a
  comment or a version has its line.
- **A newer app goes on reading every earlier `format`.** What is on the server
  stays as it was sent. With only the number raised, `readContent` would call
  all of it damaged.
- **A new setting inside `entries` doesn't**: an older app keeps it and sends it
  on. Nor does a new field inside a day of the words, which an older app
  ignores.
- **Dropping or reshaping an id, `entries`, `days` or an array of the list**
  needs a new kind, state or outer format byte: `src/keys` refuses the item as
  damaged before `format` is read.
- **What would keep an app from opening its writing at the next start is
  damaged**: no id, a date that isn't one, two comments with one id, a comment
  by anyone but `You` or `AI`, a visual form of a text (`content`) with parts
  the editor doesn't know, a folder name that is empty, only dots or has a
  slash, or a folder in one that isn't there. So a new kind of block or mark, or
  another author, needs a higher `format` too. The receiver stops at such an
  item, so nobody may send one: `fileUnit` leaves out a `content` that is nested
  too deep, and the receiver reads the Markdown.
- A deletion has [three fixed fields](../development/encryption.md#items) and no
  `format`.

## The settings

An account's settings are one item, with one entry for each setting:
`{ "format": 1, "entries": { "dailyGoal": 500, … } }` (`src/sync/settings.ts`).

| Entry                | Value                                                        |
| -------------------- | ------------------------------------------------------------ |
| `dailyGoal`          | words                                                        |
| `target file {id}`   | `{ "words", "deadline"? }`, the word target of a file        |
| `keepVersionsDays`   | how long automatic versions are kept                         |
| `shortcut {command}` | the keys of a changed shortcut, or `null` if it was given up |

**An app keeps an entry it doesn't know, or a value it can't use, as it came,
and sends it on.** Otherwise an older app would take away what a newer one set
on another device. So a value may get a new form, but an entry never a new
meaning. What an older app mustn't even keep needs a higher `format`. Looks, dictation, and everything about AI stay on each device.

## What a device notes

What a device last had in common with the server, and what it sent without an
answer so far (`src/sync/progress.ts`), is in a database of its own,
`faden-sync` (`src/platform/sync/notes.ts`). Nothing in it is locked, like the
writing on the device, and it is in no backup.

- **The names of its records begin with the set of keys** they belong to. So
  another account on this device, or new keys, get notes of their own.
- **Every later form of the record `about` must keep `account`**, as it is. It
  says whose notes they are, also to an app that can't read the rest, when the
  account is deleted.
- **Each write looks first** whether anybody else wrote since, or switched
  sending off. Then it stores nothing.
- **All notes of an account go** when it is deleted on this device, also those
  that can't be read, unless they are known to be another account's. Those of
  earlier keys go once something was sent with the new ones, except where they
  may have words that the writing hasn't (`isSpare` in
  `src/core/sync/notes.ts`). Signing out leaves them.
- **They share their room with the writing.** If saving the writing finds none,
  the texts of what was sent without an answer go first.

## A round of sending

`src/platform/sync/round.ts` sends once what the server lacks: files, folders,
named versions and deletions. The settings don't go yet. It reads the writing as
it was last saved. Only [taking in](#taking-in), which comes first, changes it.

`src/platform/sync/driver.ts` starts the rounds, only where somebody is signed
in and sending is switched on. Before the app handles its first edit
it knows which versions stay whole, or thins out none until it does. When a round
comes is in `src/core/sync/when.ts`:

- **Sending:** once the saves stop for 10 seconds, and every 2 minutes while
  somebody writes on. Hardly anybody writes on two devices at once: who changes
  the device leaves Faden here first, or comes to it there.
- **As Faden goes to the background or is closed,** what isn't sent goes at once.
  The browser may stop it anywhere: the next round finds out what arrived. Out
  of sight nothing else is done. A tab that is closed straight after the last
  key often has no time to send; the next opening does.
- **Asking what is new:** at once when somebody comes to Faden: it is opened, or
  there is a key or a press after a minute without. Then every 10 seconds for 3
  minutes, every 30 seconds until 10 are over, and then every minute. Once they
  write here, every minute. If something comes in, somebody may be writing there:
  then it is every 30 seconds for 10 minutes, also for who writes here. Most
  times there is nothing: then one small record is read here, nothing is stored,
  and the server is asked once (`src/platform/sync/ask.ts`). All is looked through every 5 minutes. What is
  being written at that moment isn't sent with it, but at its own time.
- **In front again, or online:** at once.
- **Two tabs:** whoever finds another tab at it goes on as soon as that one's
  round has ended.
- A round that left something to do is followed by another at once. One that got
  no further waits, as long as the server says or longer each time.

What that costs is under [Limits](#limits).

- **It goes on by itself** once the server says that the keys are ready, for the
  account's first device and for each that was added (`startSending`). With
  writing on both sides the question comes first. Never where it was switched
  off: why it is off is kept for each account in a record of no set of keys, also
  while signed out, for other keys, and over a restore. Switching it on or
  deleting the account removes that.
- **One tab at a time,** with a lock of the browser, and only if no other tab
  saved newer writing.
- **The first time,** nothing is stored and nothing sent until the server has
  answered. If the account is empty, all there is goes there. If nobody has
  written in this Faden yet, what the account has comes in first. With writing on
  both sides, the writer is asked first (see [Taking in](#taking-in)).
- **Stored before sent:** the notes with each send, and the item's key. So a
  round may stop anywhere: the next one finds out what arrived.
- **`409 newer`:** the item is fetched. If it came from here and only the answer
  got lost, it is noted. If not, the next round takes it in first, at once.
- **A deletion** is known by what is in Trash, if that is no older than what the
  server has. A file that is only missing isn't deleted on the server. Deleted
  for good where somebody signed in, a file leaves only its id and times there
  (`src/core/trashTrace.ts`), until the server knows. The same if Trash had no
  room for it.
- **The name of a version that was cleared** is noted by the next round. Until
  then every version the server has with a name stays whole here, so that the
  round finds it.
- **What can't go** waits, and the rest goes on: what is too large, what the
  server failed with three times while it took other things, and new items for 10
  minutes once the account is full. An item on the server that can't be read is
  left as it is. The folder list always goes.

## Taking in

`src/platform/sync/taking.ts` changes the writing here by what other devices
sent, before the round sends anything. What it needs of the app it gets from
`src/syncWriting.ts`.

- **In this order,** for each batch, and each stored before the next: a copy in
  Trash of what goes; the notes with what is expected; the writing, by the app's
  own save; the notes that it is in common. A batch is saved whole or
  not at all, and its id in the same step (`asBatch` in `src/store/saved.ts`).
- **After a stop** the next round asks whether the id of the batch that the notes
  expect is stored (`hasBatch`). If so, the batch is in common. If not, it is
  done again, and no tab can store the first try any more: one that still has it
  unsaved is told that another tab saved newer writing. The id is stored for
  each set of keys, with a format number. If that can't be read, as it is from a
  later Faden or damaged, nothing is taken in and nothing is sent.
- **On the page** it shows as when another tab saved: without a reload, with the
  caret where it was, and Undo takes back only what was typed here. If the save
  fails, the page goes back to what is stored.
- **Never over the writer's typing.** It waits until nothing was typed for 3
  seconds. The writing changes in one step, only if it
  is still what the batch was worked out from. Else the batch is worked out
  again, or a minute later.
- **Where both devices changed a text** and the two can't be joined, the later one
  stands, and both are kept as named versions of the file, "From Mac" and "From
  iPhone".
- **What the writer deleted here** is noted first, also where a send had no
  answer.
- **Room is looked for first.** Without it nothing changes, and it is tried again
  after 15 minutes. Sending goes on.
- **What can't be read here** is noted by the server's id with the version of
  Faden that couldn't. The next version asks for it once more.
- **Writing on both sides, the first time:** the round ends with the question
  (`Join`): how many files are here, how many the account has, and how many are
  the same ones. The last two come from the folder list, and are missing while the
  other device is still sending, or if the list can't be read. An account with
  neither files nor folders is joined without a question. The screen that asks is
  still to come. The answer (`answerJoin`) is in the notes until something here
  has changed. It goes for this sign-in, and until sync is switched off: after
  that, the writer is asked again.
- **Joining** first keeps a copy of all the writing here, just before the first
  change, beside those a restore keeps. After a stop before that change, the next
  round makes it anew, with what was written since. While
  the page has anything unsaved, it only waits: what came in may be on it. If
  nothing here has to change, there is none. Then it takes in as always, and sends what the account lacks. A file that
  is new to the account stays, also one with the name of another, and one that
  was deleted there comes back. If the copy can't be made, or there is no room for the first
  files, nothing has changed and nothing is sent.
- **What another device deleted** goes to Trash here, for 30 days from then on.
  Without a copy in Trash it stays. If the batch isn't saved, only copies it put
  there itself are taken out again, and none if the page may have gone on
  without the file. A file that was written in here since stays too, and is sent
  again. The open file stays on the page, with a line that says on which device
  it was deleted.
- **More than 10 files deleted elsewhere** stop the round: nothing comes in and
  nothing is sent. Only files that both devices had count: any other one stays.
  If one is found deleted only as it is fetched, the round begins anew, so that
  it is counted.
  The list of changes is read to its end before the first one goes. The round
  ends with the question (`ManyDeleted`): which files, on which devices they were
  deleted, and up to which place in the list. The screen that asks is still to
  come; until then it looks again every 15 minutes.
- **The answer** (`answerDeletions`) is in the notes before anything changes, so
  it holds after a stop as well. It goes for what the list has up to that place.
  "Delete": those files go to Trash as few would. "Bring back": they stay, with
  their folders and versions, and are sent again, so every device gets them back.
  If two devices answer differently, "bring back" wins. What is deleted later is
  counted anew.
- **After the server was put back** to an older state (the number `restored` is
  higher), the device goes on by itself and asks nobody. It forgets what was the
  same on both sides and reads the list from its start, as when joining: with a
  copy of all the writing first, and a stop if there is no room for it. What the
  server lacks is sent, and where both have another text, both are kept. Nothing
  is deleted by it: what was deleted since the backup, or not told the server yet,
  comes back, with the text that Trash has. So it waits while Trash can't be read.
  A question about many deletions from before is over, and so is its answer. Who
  was asked about joining and hadn't joined yet is still asked.
- **A file that comes back after its folder was deleted here** is at the top level
  until the list of the device that sent it tells its place.
- **A restore in Settings** switches sync off here, before the writing changes:
  the notes go (`forgetSync`), of every account that signed in here. Else the old
  texts would count as just written and replace newer ones on every device. If
  the notes can't be deleted, nothing is restored. They are looked for in every
  tab, also one where accounts are off; there, a restore goes ahead if the
  browser can't say whether there are any. "Undo restore" leaves sync
  off, too. Switched on again, this device has nothing in common with the server
  and starts as one with writing of its own.

## What the screens are told

`src/syncNews.ts` is all that a screen has to know of sync, and it has none of
sync's code. `syncNews()` says how it stands (off, a question, joining, stopped,
on) and what came in after joining; `answerSync` has the answers. What is said is
worked out in `src/core/sync/news.ts`, from how the last round ended and from the
notes.

- **What was put off stays so** after a reload, with the question as it was. It
  goes for the sign-in that was asked, until sync is switched off, and for many
  deletions until a file is deleted that wasn't among them.
- **What joining changed** is counted batch by batch beside the notes of each
  (`src/core/sync/joined.ts`), so a stop counts nothing twice. It is told once
  all has come in, and deleted once the writer has read it.
- **Why sync is off** is known after a reload too: the writer switched it off, or
  a restore did. Before it goes on by itself, nothing is told.
- **How the rounds go** (`src/core/sync/rounds.ts`) is told beside that, and
  stored nowhere: when all was there, how many files have gone, why it waits, and
  what can't go. What is over within a minute isn't told, such as another tab
  that has its turn. The screens say that a round sends only once it has lasted
  two seconds, and ask the browser whether it is offline
  (`src/ui/account/who.ts`); the words are in `states.ts` beside it.
- **Writing that couldn't be moved to records** ends each round with
  `old-storage`: nothing comes in and nothing is sent. Each start tries the move
  again.

## Numbers

- **`version`** belongs to an item. The device chooses it: one more than the
  version its change builds on (**`base`**, 0 for none), and at least
  `restored` × 2^32.
- **`seq`** belongs to an account and goes up with each save. It is the order
  of the list of changes, and only that list shows it.
- **`restored`** is 0 until the database is put back to an older state. Then it
  goes up, so that no version number is given twice for different content.

## Requests

Every request has these headers:

| Header           | Value                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `Authorization`  | `Bearer` and the device's token                                                                                           |
| `Faden-Set`      | The name of the key set                                                                                                   |
| `Faden-Proof`    | The [proof](../development/encryption.md#keys) that the device has the account key                                        |
| `Faden-Restored` | The number `restored` the device knows. Only a device that starts from the beginning (`changes?after=0`) may leave it out |

Bytes in headers and JSON are hex in small letters. Numbers have no sign and no
zeros in front.

| Request                              | Answer                                                                                                                                                                                                                |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/sync/changes?after={n}`    | `200 { restored, changes, next, more, used, limit }`: at most 200 items saved after place `n`, each `{ id, version, seq, state, key, size, at }`, with `locked` for a deletion                                        |
| `GET /api/sync/items/{id}`           | `200` with the newest version's locked bytes, and `Faden-Version`, `Faden-State` and `Faden-Key`. `404 not-found`; `404 lost` with `version`: the row is there and the file isn't                                     |
| `PUT /api/sync/items/{id}`           | `200 { version, used, limit }`. The body is the locked item. More headers: `Content-Length`, `Content-Type: application/octet-stream`, `Faden-Base`, `Faden-Version`, `Faden-Key` and `Faden-Sum`, the body's SHA-256 |
| `POST /api/sync/items/{id}/delete`   | `200 { version, used, limit }`. JSON: `{ base, version, key, locked, versions }`, `locked` being the locked deletion (29 to 4,096 bytes) and `versions` the ids of the file's versions, 0 to 1,000                    |
| `POST /api/sync/items/{id}/versions` | `200 {}`. JSON: `{ versions }`, 1 to 1,000                                                                                                                                                                            |

- **Deleting** a file names its versions, so that the server can clear them later:
  it doesn't know by itself which they are. If there are more than 1,000, the
  device first names the rest with `/versions`, and then deletes. Ids the server
  doesn't have are passed over, and cost the same.
- **A device goes on from `next`, and only once it has stored the whole page.**
  An item that is saved meanwhile moves to the end of the list. So it may come
  twice, and is never missed.
- A `503`, or no answer, means only: try again later. Neither that nor any
  other answer is a reason to delete something on the device. But if the same
  bytes get a `503` a few times while other requests work, the device has to
  stop sending them and say so: a wrong `Faden-Sum` ends in a `503` too.

**The checks are made in this order, and the first that fails is the answer:**

| Fails if                                                                                              | Answer                                                            |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Another site asks                                                                                     | `403 wrong-site`                                                  |
| There is no such address, or not with this method                                                     | `404 not-found`, `405 wrong-method`                               |
| Accounts are closed or not set up, or there is no bucket                                              | `503 not-available`                                               |
| Too many requests came from this network                                                              | `429 too-many`                                                    |
| A header or the address isn't as described                                                            | `400 bad-request`                                                 |
| Database and bucket don't both name this site and the same `restored`                                 | `503 not-available`                                               |
| The device isn't signed in                                                                            | `401 signed-out`                                                  |
| Too many requests came from this account                                                              | `429 too-many`                                                    |
| The account has another key set, or none                                                              | `409 other-set`                                                   |
| The proof is wrong                                                                                    | `403 proof`                                                       |
| The site was restored since                                                                           | `409 restored`, with `restored`                                   |
| _Saving a file only:_ the length is missing, below 29 bytes, or above 10,000,000                      | `411 no-length`, `400 bad-request`, `413 too-large`               |
| _Saving and deleting:_ the item's version isn't `base`                                                | `409 newer`, with `item` as it is. An item without a row is taken |
| `version` isn't higher than `base`, or not from `restored` × 2^32 up to below (`restored` + 1) × 2^32 | `400 bad-request`                                                 |
| The account is full                                                                                   | `413 full`, with `used` and `limit`                               |
| The account's allowance is used up                                                                    | `429 later`, with `seconds` until this request would be taken     |
| The whole site's day is used up                                                                       | `429 today`, with `seconds` until midnight, UTC                   |

The two with `seconds` have a `Retry-After` header too. If the database has no
tables, that is noticed only when it is asked: after the limit for the network.

## Saving

The file goes to the bucket first, under a new name. Then one transaction
decides (`cloudflare/sync/statements.js`): its first statement checks once more
everything that may have changed meanwhile, on the row of the account, and
leaves the request's mark there. The other statements do something only if they
find that mark. So of two devices that save the same item at once, one is taken
and the other is told `newer`.

- If it isn't taken, the new file is deleted again, unless a row names it after
  all. Then the checks are made again to say why, without counting the request
  a second time.
- If the database fails at this point, the file stays, because the save may
  have been taken all the same.
- A file that was replaced isn't deleted but noted in `old_copy`: the database
  can be put back to an earlier moment only if its files are still there.

A deletion works in the same way, only without a file: the locked deletion is in
the row.

## The hourly run

`cloudflare/sync/clean-up.js`. Each part goes by what is certain, and one that
fails doesn't stop the others.

1. **Versions of deleted files.** 30 days after a file was deleted, those that
   were named for it are emptied. The version number stays, and the devices are
   told. A file that is back by then keeps its versions. In one run: 1,000 deleted
   files that have no versions, and 20 that have some.
2. **Replaced files** go 8 days after they were replaced, unless a row names them
   again or their account isn't there. That is a day more than the database can be put back on Cloudflare's
   free plan. **On the paid plan it is 30 days: then change `COPIES_STAY` to 31
   days first.**
3. **Deleted accounts,** see below.
4. **Files no row names,** left by saves that failed: 1,000 files of the bucket
   are looked at each time, round and round. One that is more than a day old is
   noted like a replaced one, and goes 8 days later.

A file of an account nobody knows is never touched.

## Deleting an account

`cloudflare/account/delete.js`. First its **mark** goes into the bucket,
`deleted/{account}` with `{ "at": time, "done": false }`. A database that is put
back to an older state doesn't know that the account was deleted, but the bucket
does. Then the account is deleted, with a note in the table `gone`, the mark gets
`"done": true`, and the files and rows go. That counts for the site's day; what
is left at its end, the hourly run does.

If it stops in between, the hourly run finds out by both what happened: it
finishes the deletion, or takes the mark away after a day if the account is
still there. Mark and note stay for 31 days, so that an upload that comes late
is found too. A note without its mark gets one again. An account with files
can't be deleted while the bucket can't be reached.

## The report

With the secret `OPERATOR_EMAIL` the hourly run sends an email, once a day at
most, and only if there is something to look at. It has counts and ids of
accounts, no address.

| It says                                  | What to do                                                                                               |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| The files take up more than 7 GB         | The free plan ends at 10 GB                                                                              |
| Sync has used up its writing for one day | Saving stopped until midnight, UTC, or nearly did. Reading and signing in go on                          |
| Files no row names                       | Saves failed at the last step. A few are nothing to worry about; many mean that the database had trouble |
| Parts of the run that failed             | They are tried again every hour. If it goes on, look at Cloudflare's status                              |
| Files of accounts nobody knows           | The database is probably older than the bucket. Delete nothing before that is clear                      |
| Marks that don't fit the database        | The same. An account that has a mark with `"done": true` and is there was deleted by its writer          |

## Limits

Constants in `cloudflare/sync/limits.js`.

- **Space:** 100 MB for each account. Every item counts as at least 1,000
  bytes. What needs no more space than before is taken also in a full account.
- **Allowance:** each account may write 40,000 rows and 500 MB at once. Both
  refill all the time, one row each 1.25 seconds and 6,000 bytes a second. A
  new item costs 4 rows, a change or a deletion 8, naming without a deletion 2,
  and each version that is named 2, whether the server has it or not. An upload
  that is refused costs nothing, because it leaves nothing, and a connection that
  breaks off isn't the writer's fault. How often that can be tried is limited by
  the requests below.
- **The whole site** writes at most 60,000 rows a day for sync. That leaves
  enough of the free plan's 100,000 for signing in. The hourly run may go on up
  to 75,000.
- **Requests:** Cloudflare's own counters take 2,400 a minute from one network
  (`SYNC_NETWORK`) and 1,200 from one account (`SYNC_LIMIT`). The list of changes
  counts apart, 60 a minute (`SYNC_LIST`), because a full page reads about 200
  rows and the free plan has 5 million reads a day for everything. That is
  enough to list 12,000 items in one minute. Each item is then fetched or sent with
  a request of its own. So a device that joins 1,000 files with the
  account's 1,000, each with three versions, takes about 7,400 requests and at
  least 6 minutes. A round that is refused goes on a minute later.
- **What writers use,** measured for one who writes 2 hours a day, with pauses and
  two devices open, and leaves one of them open for 6 more hours
  (`tests/sync-day.test.js`): 76 sendings, each a change, so about 600 rows
  written. About 1,050 requests, most of them asking what is new, each of which
  reads about 5 rows and writes none. Three quarters come from the other device:
  during the 2 hours something keeps coming in there, and then it is only open.
  Who stops for 10 seconds after each sentence sends more: nearly 6 times a minute
  if the sentences are very short or dictated.

  | Writers a day | Requests | Rows written | Free plan          |
  | ------------- | -------- | ------------ | ------------------ |
  | 2             | 2,100    | 1,200        | fits               |
  | 20            | 21,000   | 12,000       | fits               |
  | 100           | 105,000  | 61,000       | doesn't: paid plan |

  From about 95 writers a day it no longer fits: their requests reach the free
  plan's 100,000, and the rows for sync their 60,000.

  Each sending replaces a whole file, which stays 8 days: for a chapter of 30 kB
  that is 18 MB a writer, for a book of 500 kB in one file 300 MB. The hourly run
  takes away 12,000 a day at most, which is what about 160 writers replace.

## Closing it

```sh
npx wrangler secret put ACCOUNTS_CLOSED --env staging
```

While this secret is set, to anything, `/api/account` and `/api/sync` answer
`503`, and the hourly run touches neither accounts nor files. It works at once and stays
through a deploy. `npx wrangler secret delete ACCOUNTS_CLOSED --env staging`
opens them again.

## After a restore

Cloudflare can put the database back to any minute of the last 7 days (30 on the
paid plan). The bucket isn't put back, so the two don't fit together any more:
an account that was deleted since is there again, version numbers would be given
twice, what was saved since has no row, and devices that were signed out would be
signed in.
`scripts/restore-accounts.mjs` puts that right. Examples for staging; for the live
site, use `faden-accounts`, `live` and no `--env staging`.

1. [Close it](#closing-it), and wait 16 minutes: an hourly run that has begun goes
   on, for up to 15.
2. Run the script once as in step 4, and keep what it says: only the database as it
   is now knows when a device was last seen, and which deletions failed. Then note
   where the database is, in case you want to go back, and put it back:

   ```sh
   npx wrangler d1 time-travel info faden-accounts-staging
   npx wrangler d1 time-travel restore faden-accounts-staging --timestamp 2027-01-04T09:00:00Z
   ```

3. If there are tables in `cloudflare/migrations-accounts/` that are newer than
   that time, make them again.
4. Look at what there is. This changes nothing. The id is the database's:

   ```sh
   node scripts/restore-accounts.mjs staging --database <id>
   ```

   - **Deleted accounts** are deleted again.
   - **A deletion that was begun,** and nobody knows whether it was finished: answer
     with `--delete <account>` or `--keep <account>`. **What the
     script said in step 2 decides.** If it named the account as still there, the
     deletion had failed: `--keep`. If it didn't name it, the deletion was
     finished: `--delete`. Only if step 2 couldn't be run, go by the newest file in
     the bucket: one that came well after the deletion began means `--keep`. One
     that came in the same moment says nothing, because a save may have been on its
     way. The day a device was last seen says nothing either: it is as old as the
     database.
   - **Accounts made after that time** are gone, and can't be made again. Their
     writers need a new invitation; their files are still on their devices. The
     locked files stay in the bucket until you give `--delete <account>`.
   - **Items saved after that time** get their row from the bucket, also if no
     device has them any more. What was _deleted_ after that time isn't known
     there: it is back until a device deletes it again. If there are two files with
     the same number, one is from a save that failed. The later one is taken, which
     is nearly always right.
   - **Accounts with files but no keys** had none yet at that time. Their writers
     have to sign in first on a device that has their writing: a new one would
     make other keys, and couldn't open these files. All recovery keys go back to what they were then, until a device sends the newer one.
   - **Items whose file isn't in the bucket:** normally none. A device that has
     the item sends it again. If no device has it, it is lost.

5. Do it, with the same answers and `--yes`. It checks that the site is closed,
   and waits another 16 minutes for what was still running. If it stops, run it
   again, and **leave the site closed until it is done**. On the free plan the
   database takes 100,000 rows a day, about 20,000 items from the bucket; it then
   stops, and goes on the next day. Deleted files keep their versions for 30 days
   from then on.
6. Open it again. Every writer has to sign in again on each device. The devices
   then hear that the site was restored, keep everything they have, and send what
   the server is missing. What was deleted since the backup comes back.

The script uses Wrangler's login on your computer. It shows ids and times, never
an address.

## Setting it up

Not done for any site yet. Once for each site, staging first, after the [accounts](accounts.md#setting-it-up).
For the live site, use `faden-sync`, `faden-accounts`, `"live"` and no
`--env staging`.

1. Make the bucket, in the EU. Its place can't be changed later. Leave its
   public access off:

   ```sh
   npx wrangler r2 bucket create faden-sync-staging --jurisdiction eu
   ```

2. Say which site it belongs to. Without this everything answers `503`:

   ```sh
   echo '{"site":"staging","restored":0}' > site.json
   npx wrangler r2 object put faden-sync-staging/site --remote --jurisdiction eu --file site.json
   ```

3. Say where the [report](#the-report) goes:

   ```sh
   npx wrangler secret put OPERATOR_EMAIL --env staging
   ```

4. In GitHub, under Settings → Environments, add the variable `SYNC_BUCKET` with
   the value `faden-sync-staging` to `staging` (or `faden-sync` to
   `production`).
5. Deploy as usual. The log says "The bucket with the locked files is bound".

To turn it off again, remove the variable and deploy. The bucket and the tables
stay as they are, nothing is cleaned up, and accounts that have files can't be
deleted.
