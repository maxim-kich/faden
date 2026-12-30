# Locked files

The part of the web app's server that keeps the locked files of an account, so
that a writer's devices can exchange them: `/api/sync/*`
(`cloudflare/sync/`). **Nothing in the app uses it yet**, and until a site has a
bucket for it, every request answers `503`. It needs [accounts](accounts.md),
and uses their database.

**Still missing, so it can't be set up for anybody yet:** the steps after the
database is put back to an older state.

Everything is [locked on the device](../development/encryption.md) before it is
sent. An **item** is a file, a version of a file or the folder list. The server
isn't told which, and can open none.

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
rows could be made anew from the bucket alone.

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
   again. That is a day more than the database can be put back on Cloudflare's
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
- **Requests:** Cloudflare's own counters take 1,200 a minute from one network
  (`SYNC_NETWORK`) and 600 from one account (`SYNC_LIMIT`). The list of changes
  counts apart, 60 a minute (`SYNC_LIST`), because a full page reads about 200
  rows and the free plan has 5 million reads a day for everything. That is
  enough for a first download of 12,000 items in one minute.

## Closing it

```sh
npx wrangler secret put ACCOUNTS_CLOSED --env staging
```

While this secret is set, to anything, `/api/account` and `/api/sync` answer
`503`, and the hourly run touches neither accounts nor files. It works at once and stays
through a deploy. `npx wrangler secret delete ACCOUNTS_CLOSED --env staging`
opens them again.

## Setting it up

Not done for any site, and not to be done before the missing parts are there.
Once for each site, staging first, after the [accounts](accounts.md#setting-it-up).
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
