# Accounts

The part of the web app's server that knows who somebody is:
`/api/account/*` (`cloudflare/account/`). **Nothing in the app uses it yet**,
and until a site has a database for it, every request answers `503`.

Accounts are by invitation. A writer signs in with a code sent by email. That
says who they are; it never opens their writing, which will be
[locked on their device](../development/encryption.md) before it is sent.

## What is kept

In a D1 database of its own, apart from the waitlist's
(`cloudflare/migrations-accounts/`):

| Table     | What                                                                                                       | Until                                                                      |
| --------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `account` | The email address, a random id, when it was made                                                           | The account is deleted                                                     |
| `session` | A signed-in device: what it calls itself, when it was added, the day it was last seen, a hash of its token | It signs out, or 180 days without contact, the last of them still counting |
| `attempt` | One for each code asked for: hashes of the address, the network, the code                                  | A day                                                                      |
| `invite`  | A hash of the invitation, and which account was made with it                                               | 30 days                                                                    |

- An address is kept only once it has an account. One that somebody typed is
  kept as a hash.
- Codes, invitations, addresses and network addresses are hashed with the
  secret `ACCOUNT_SECRET`, because they are short enough to be guessed from a
  plain hash. Tokens are 32 random bytes and hashed with plain SHA-256.
- What is over stops counting at once. Its row goes with the next scheduled
  run, which comes every hour.
- Nothing about a request is logged, and no error says more than one word.

## Requests

JSON both ways, 4 KB at most. A signed-in device sends its token as
`Authorization: Bearer …`; there is no cookie. Only pages of the same site may
ask: there are no CORS headers, and any other `Origin` is refused.

| Request                                                      | Answer                                                                                                                                                                                                         |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/account/code` `{ email, invitation? }`            | `200 { attempt }`, whether an email goes out or not. `400 invitation`: wrong, used or over                                                                                                                     |
| `POST /api/account/sign-in` `{ attempt, email, code, name }` | `201 { token, account, device }`. `401 wrong-code` with `left`; `410 code-over`: ask for a new one; `409 invitation`: since the code was asked for, somebody else has used it, it was withdrawn, or it ran out |
| `GET /api/account`                                           | `200 { account, device }`                                                                                                                                                                                      |
| `DELETE /api/account/devices/this`                           | `204`: signed out                                                                                                                                                                                              |
| `POST /api/account/invitations` `{ email? }`, operator only  | `201 { id }` and sent; without an email `{ id, code }`. `502 not-sent`: it was withdrawn                                                                                                                       |
| `DELETE /api/account/invitations/{id}`, operator only        | `204`: withdrawn                                                                                                                                                                                               |

Any of them can answer `{ "error": … }` with `400 bad-request`,
`401 signed-out` (or `operator`), `403 wrong-site`, `404 not-found`,
`405 wrong-method`, `429 too-many` or `503 not-available`. A `503` never means
that a device is signed out.

- **The same answer for every address.** Whether an address has an account
  isn't said, not in words and not by the time it takes: the work is the same,
  and the email goes out after the answer. So the answer can't say either that
  an email couldn't be sent.
- **A code** has 8 digits and works once, for 10 minutes, with 5 tries, only
  for the device that asked and the address it asked for.
- **Limits** are counted in the database, by the same statement that adds what
  is counted. They are constants at the top of `cloudflare/account/sign-in.js`
  and `invitations.js`. Before that, Cloudflare's own counter
  (`ACCOUNT_LIMIT`) takes 120 requests a minute from one network.

## Trying it here

`npm start` and previews run the same code on a database in memory, until they
stop. Emails aren't sent but shown on the terminal, with their codes.

```sh
node scripts/invite.mjs http://localhost:3001
```

## Setting it up

Not done for any site yet. Once for each site, staging first, with Wrangler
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
   npx wrangler d1 execute faden-accounts-staging --remote --command "INSERT INTO site (name) VALUES ('staging')"
   ```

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

To turn accounts off again, remove the variable and deploy. The database stays
as it is.

## Inviting somebody

```sh
node scripts/invite.mjs live name@example.com   # sends it
node scripts/invite.mjs live                    # shows it, to pass on by hand
node scripts/invite.mjs live --withdraw <id>
```

It asks for the operator's key, or reads it from a file with `--key-file`. An
invitation works once, for 30 days, with any address. At most 10 can be made
in a day.
