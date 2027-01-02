# Accounts

The part of the web app's server that knows who somebody is:
`/api/account/*` (`cloudflare/account/`). The app asks it only
where somebody signs in or is signed in, and only if its flag `invited` or
`accounts` is on ([Feature flags](../development/architecture.md#feature-flags)).
Until a site has a database for it, every request answers
`503`.

Accounts are by invitation. A writer signs in with a code sent by email. That
says who they are; it never opens their writing, which will be
[locked on their device](../development/encryption.md) before it is sent.

## What is kept

In a D1 database of its own, apart from the waitlist's
(`cloudflare/migrations-accounts/`):

| Table     | What                                                                                                                                                                                                                                                                                                | Until                                                                      |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `account` | The email address, a random id, when it was made. The writer's first and last name, if they joined the waitlist. For the keys: the name of the key set, the account key locked with the recovery key, its number, and a hash of the [proof](../development/encryption.md#keys) that a device has it | The account is deleted                                                     |
| `session` | A signed-in device: what it calls itself, when it was added, the day it was last seen, a hash of its token                                                                                                                                                                                          | It signs out, or 180 days without contact, the last of them still counting |
| `pairing` | While a device is added: the two devices and their four messages. The first has the new device's name; the last has the account key, locked so that the server can't open it                                                                                                                        | Ten minutes, or sooner                                                     |
| `attempt` | One for each code asked for: hashes of the address, the network, the code                                                                                                                                                                                                                           | A day                                                                      |
| `gone`    | The id of an account that was deleted                                                                                                                                                                                                                                                               | 31 days                                                                    |
| `invite`  | A hash of the invited address, and which account was made with it                                                                                                                                                                                                                                   | 30 days                                                                    |

- An address is kept only once it has an account. One that somebody typed is
  kept as a hash.
- The name is copied from the [waitlist's database](deploying-web.md#the-waitlist)
  since `0004_names.sql`: from the confirmed entry with the same address, the
  first time a device of the account asks about it. From then on the account has
  its own, also once the entry is deleted. It can't be changed. Only the
  account's own devices are told, and no email or error has it. Without an entry,
  or if the waitlist can't be asked, there is none.
- Codes, addresses and network addresses are hashed with the
  secret `ACCOUNT_SECRET`, because they are short enough to be guessed from a
  plain hash. Tokens are 32 random bytes and hashed with plain SHA-256.
- What is over stops counting at once. Its row goes with the next scheduled
  run, which comes every hour.
- What is deleted, an address too, stays in D1's own copies for restoring the
  database: 7 days on Cloudflare's free plan, 30 on the paid one.
- AhaSend, which sends the emails, keeps each for
  [one day](deploying-web.md#the-waitlist).
- Nothing about a request is logged, and no error says more than one word.

## Requests

JSON both ways, 4 KB at most. A signed-in device sends its token as
`Authorization: Bearer …`; there is no cookie. Only pages of the same site may
ask: there are no CORS headers, and any other `Origin` is refused.

| Request                                                                       | Answer                                                                                                                                                                      |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/account/code` `{ email }`                                          | `200 { attempt }`, whether an email goes out or not.                                                                                                                        |
| `POST /api/account/sign-in` `{ attempt, email, code, name }`                  | `201 { token, account, device }`. `401 wrong-code` with `left`; `410 code-over`: ask for a new one                                                                          |
| `GET /api/account`                                                            | `200 { account, device, keys }`; `keys` is `null` or `{ set, recovery }`. With `name: { firstName, lastName }` if there is one                                              |
| `GET /api/account/devices`                                                    | `200 { devices }`, each `{ id, name, added, seenDay, this }`                                                                                                                |
| `PATCH /api/account/devices/{id}` `{ name }`                                  | `204`                                                                                                                                                                       |
| `DELETE /api/account/devices/{id}`, or `/this`                                | `204`: signed out, also if it was already. A pairing it was part of ends                                                                                                    |
| `PUT /api/account/keys` `{ set, recovery, proof }`                            | `201`: the first. `200`: replaced, or the same again. `409 other-set`, `older` (a lower number) or `different` (the same number), each with `keys` as they are; `403 proof` |
| `POST /api/account/pairing` `{ message }`                                     | `201 { pairing }`, from the new device. It takes the place of any other                                                                                                     |
| `GET /api/account/pairing`                                                    | `200 { pairing, message }`: what another device has started. `{ pairing: null }`: nothing                                                                                   |
| `GET /api/account/pairing/{id}`                                               | `200 { messages }` so far, to its two devices only. `404`: over, stopped or replaced                                                                                        |
| `PUT /api/account/pairing/{id}/{2, 3 or 4}` `{ message }`, for 2 also `proof` | `204`, also for the same bytes again. `409 changed` (other bytes), `out-of-order`, `taken` (another device answered) or `other-set`; `403 proof` or `wrong-device`          |
| `DELETE /api/account/pairing/{id}`                                            | `204`: stopped, finished, or the digits were wrong                                                                                                                          |
| `POST /api/account/delete` `{ account }`                                      | `204`: the account is deleted, now or before. Else `401 signed-out`                                                                                                         |
| `POST /api/account/invitations` `{ email }`, operator only                    | `201 { id }`, and an email about it is sent. `502 not-sent`: it was withdrawn                                                                                               |
| `DELETE /api/account/invitations/{id}`, operator only                         | `204`: the address isn't invited any more                                                                                                                                   |

Any of them can answer `{ "error": … }` with `400 bad-request`,
`401 signed-out` (or `operator`), `403 wrong-site`, `404 not-found`,
`405 wrong-method`, `429 too-many` or `503 not-available`. A `503` never means
that a device is signed out.

- **The same answer for every address.** Whether an address has an account or
  is invited isn't said in words, and the time it takes is kept close: the
  database is asked the same, and the email goes out after the answer. So the
  answer can't say either that an email couldn't be sent.
- **A code** has 8 digits and works once, for 10 minutes, with 5 tries, only
  for the device that asked and the address it asked for.
- **Bytes** (keys, proof, messages) are sent as hex in small letters.
- **The keys** can be set by the first device that has some. After that, being
  signed in isn't enough: the proof is needed too, because somebody who can
  read the writer's email can sign in. A lower number is never taken.
- **Adding a device:** who may send which message, and when, is part of each
  statement. The devices don't rely on these checks: they find out by
  themselves if the server changes a message.
- **Deleting** takes one request of a signed-in device; the app asks the writer
  before. So whoever holds an unlocked device that is signed in can delete the
  account and what the server has. The writing on the devices stays. With the
  account go its [locked files](locked-files.md#deleting-an-account).
- **An email tells the owner of the address** that the account is deleted. It is
  sent once, after the answer. If the email service fails just then, or the
  request stops before that, none comes.
- **Deleted, or only signed out?** Both end the sign-in. A device whose answer
  got lost asks the same again: for 31 days the server knows the ids of accounts
  that were deleted, and answers `204` to whoever names one, signed in or not.
  A device that is signed in to another account gets `400`.
  Only the account's devices know its id. After that time it says `signed-out`,
  and the app never takes that for deleted.
- **Limits** are counted in the database, by the same statement that adds what
  is counted. They are constants at the top of `cloudflare/account/sign-in.js`
  and `invitations.js`. Before that, Cloudflare's own counter
  (`ACCOUNT_LIMIT`) takes 120 requests a minute from one network.

## Trying it here

`npm start` and previews run the same code on a database in memory, until they
stop. Emails aren't sent but shown on the terminal, with their codes.

```sh
node scripts/invite.mjs http://localhost:3001 name@example.com
```

## Setting it up

Done for both sites. Once for each site, staging first, with Wrangler
logged in (`npx wrangler login`). For the live site, use `faden-accounts`,
`'live'` and no `--env staging`.

1. Make the database, in the EU. Its place can't be changed later:

   ```sh
   npx wrangler d1 create faden-accounts-staging --jurisdiction eu
   ```

   It prints the `database_id`. Don't add it to `wrangler.jsonc`.

2. Make the tables, and say which site the database belongs to. Without this,
   or with another site's name, everything answers `503`:

   ```sh
   npx wrangler d1 execute faden-accounts-staging --remote --file cloudflare/migrations-accounts/0001_accounts.sql
   npx wrangler d1 execute faden-accounts-staging --remote --file cloudflare/migrations-accounts/0002_devices.sql
   npx wrangler d1 execute faden-accounts-staging --remote --file cloudflare/migrations-accounts/0003_items.sql
   npx wrangler d1 execute faden-accounts-staging --remote --file cloudflare/migrations-accounts/0004_names.sql
   npx wrangler d1 execute faden-accounts-staging --remote --command "INSERT INTO site (name) VALUES ('staging')"
   ```

   A database from before one of these files needs only those that are newer, in
   this order and once each. Run them before the server that uses them is deployed.

3. Give the Worker its two secrets, different ones for each site. Make each
   with `openssl rand -hex 32`:

   ```sh
   npx wrangler secret put ACCOUNT_SECRET --env staging
   npx wrangler secret put OPERATOR_KEY --env staging
   ```

   Keep `OPERATOR_KEY` in a password manager: the script asks for it, and it
   can do nothing but make and withdraw invitations. `ACCOUNT_SECRET` isn't
   needed again. A new one ends open codes and invitations, and signs nobody
   out. The two secrets for AhaSend are the
   [waitlist's](deploying-web.md#setting-up-the-waitlist).

4. In GitHub, under Settings → Environments, add the variable
   `ACCOUNTS_DATABASE_ID` with the id to `staging` (or `production`).
5. Deploy as usual. The log says "The accounts' database is bound". Then
   invite an address of your own and sign in.

To close them for a while, for instance while the database is put back to an
older state, there is [a secret](locked-files.md#closing-it).

To turn accounts off again, remove the variable and deploy. The database stays
as it is.

## Turning it on

On staging everybody sees "Sign in". On the live site it and an invitation's
link show nothing until `invited` is `true` in `src/flags.ts`
([Feature flags](../development/architecture.md#feature-flags)). Only the owner
decides that, in a pull request of its own. Before it is released:

- `PRIVACY.md` covers accounts and sync, as it promises under "Changes";
- the server is [set up](#setting-it-up).

## Inviting somebody

Only once accounts are [turned on](#turning-it-on).

```sh
node scripts/invite.mjs live name@example.com
node scripts/invite.mjs live --withdraw <id>
```

It asks for the operator's key, or reads it from a file with `--key-file`. An
invitation is for that address and lasts 30 days: when the address first signs
in, the account is made. The email's link opens Faden and holds no secret, only
the address, so it can be opened anywhere, or not at all. At most 10 can be
made in a day.

An invitation that is still open stays open when the address's account is
deleted: until its 30 days are over, the address can make a new account with it.

Somebody who signs in with another address hears nothing: the page can't say
that the address isn't invited, and no email comes.

Before more people are invited, the limits for codes need another look.
