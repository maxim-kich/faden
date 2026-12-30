# Locked files

The part of the web app's server that keeps the locked files of an account, so
that a writer's devices can exchange them: `/api/sync/*`
(`cloudflare/sync/`). **Nothing in the app uses it yet**, and until a site has a
bucket for it, every request answers `503`. It needs [accounts](accounts.md),
and uses their database.

**Still missing, so it can't be set up for anybody yet:** deleting a file,
clearing up what is replaced, deleting an account's files with the account, and
the steps after a restore.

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
| `files/{account}/{item}/{save}` | One locked file. `save` is random and new for each upload, so nothing is ever written over              |

Each file also carries its version, its locked key and `restored`, so that the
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

| Request                           | Answer                                                                                                                                                                                                                |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/sync/changes?after={n}` | `200 { restored, changes, next, more, used, limit }`: at most 200 items saved after place `n`, each `{ id, version, seq, state, key, size, at }`, with `locked` for a deletion                                        |
| `GET /api/sync/items/{id}`        | `200` with the newest version's locked bytes, and `Faden-Version`, `Faden-State` and `Faden-Key`. `404 not-found`; `404 lost` with `version`: the row is there and the file isn't                                     |
| `PUT /api/sync/items/{id}`        | `200 { version, used, limit }`. The body is the locked item. More headers: `Content-Length`, `Content-Type: application/octet-stream`, `Faden-Base`, `Faden-Version`, `Faden-Key` and `Faden-Sum`, the body's SHA-256 |

- **A device goes on from `next`, and only once it has stored the whole page.**
  An item that is saved meanwhile moves to the end of the list. So it may come
  twice, and is never missed.
- A `503`, or no answer, means only: try again later. Neither that nor any
  other answer is a reason to delete something on the device.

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
| _Saving only:_ the length is missing, below 29 bytes, or above 10,000,000                             | `411 no-length`, `400 bad-request`, `413 too-large`               |
| The item's version isn't `base`                                                                       | `409 newer`, with `item` as it is. An item without a row is taken |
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

## Limits

Constants in `cloudflare/sync/limits.js`.

- **Space:** 100 MB for each account. Every item counts as at least 1,000
  bytes. What needs no more space than before is taken also in a full account.
- **Allowance:** each account may write 40,000 rows and 500 MB at once. Both
  refill all the time, one row each 1.25 seconds and 6,000 bytes a second. A
  new item costs 4 rows, a change 8.
- **The whole site** writes at most 60,000 rows a day for sync. That leaves
  enough of the free plan's 100,000 for signing in and clearing up.
- **Requests:** Cloudflare's own counters take 1,200 a minute from one network
  (`SYNC_NETWORK`) and 600 from one account (`SYNC_LIMIT`).

## Closing it

```sh
npx wrangler secret put ACCOUNTS_CLOSED --env staging
```

While this secret is set, to anything, `/api/account` and `/api/sync` answer
`503`, and the hourly run doesn't touch accounts. It works at once and stays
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

3. Make the tables:

   ```sh
   npx wrangler d1 execute faden-accounts-staging --remote --file cloudflare/migrations-accounts/0003_items.sql
   ```

4. In GitHub, under Settings → Environments, add the variable `SYNC_BUCKET` with
   the value `faden-sync-staging` to `staging` (or `faden-sync` to
   `production`).
5. Deploy as usual. The log says "The bucket with the locked files is bound".

To turn it off again, remove the variable and deploy. The bucket and the tables
stay as they are.
