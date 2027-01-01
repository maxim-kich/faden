# Deploying the web app

The web app is served by Cloudflare at https://writer.fdn.md, as static
files with a small Worker. Cloudflare serves the built files and keeps
the [waitlist](#the-waitlist): a name and an email for each writer who
joins it, never any writing. There are no accounts. A second site,
https://staging.writer.fdn.md, can serve the same build for checking (see
[Staging](#staging)).

## What runs where

- **Workers static assets** serve `dist/`, the output of `npm run build`.
- **`cloudflare/worker.js`** runs only for addresses with no file of their
  own: `/` and other page addresses answer with the app's page;
  `POST /api/waitlist` adds a writer to the [waitlist](#the-waitlist)
  (`cloudflare/waitlist.js`) and sends the email that asks them to confirm,
  whose link opens `/api/waitlist/confirm`; `/api/account/*` is for
  [accounts](accounts.md), and answers `503` until a site has a database for
  them; `/api/sync/*` keeps [locked files](locked-files.md), and answers `503`
  until a site has a bucket for them; the rest of `/api` and `/api/*`
  answers `404`; `/speech/*` answers with
  [dictation's files](#dictations-files) (`cloudflare/speech.js`); anything else answers a plain
  `404`. Every hour it deletes the waitlist's entries left unconfirmed for
  more than 7 days, and sends the waitlist's emails that had to wait. It also
  clears up what is over of accounts and locked files.
- **`wrangler.jsonc`** holds the settings, and **`public/_headers`** the
  response headers, including the Content-Security-Policy. The build copies
  `_headers` into `dist/`; Cloudflare reads it and never serves it.

| Setting                                     | Why                                                                                                                  |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `routes`: `writer.fdn.md`, `custom_domain`  | The app's one address.                                                                                               |
| `env.staging`                               | Staging: Worker `writer-staging` at `staging.writer.fdn.md`, otherwise the same settings. See [Staging](#staging).   |
| `workers_dev: false`, `preview_urls: false` | No second address. Browser storage belongs to an address, so a second one would hold a separate copy of the writing. |
| `html_handling: "none"`                     | Files keep their names. The offline worker stores `/index.html`, which must not redirect to `/`.                     |
| `not_found_handling: "none"`                | Addresses with no file go to `cloudflare/worker.js`.                                                                 |
| `run_worker_first: ["/api", "/api/*"]`      | `/api` never belongs to the app.                                                                                     |
| `observability.enabled: false`              | No request logs are kept.                                                                                            |
| `ratelimits`: `WAITLIST_LIMIT`              | The waitlist takes 5 requests a minute from one address. Each site has its own counter.                              |
| `ratelimits`: `ACCOUNT_LIMIT`               | The same for `/api/account`: 120 a minute from one network.                                                          |
| `ratelimits`: `SYNC_…`                      | The same for `/api/sync`: 2,400 a minute from one network; for one account 1,200, and 60 for the list of changes.    |
| `triggers.crons`: `0 * * * *`               | Every hour the Worker deletes waitlist entries left unconfirmed for more than 7 days, and sends emails that waited.  |

**The address never changes.** Browser storage belongs to an address, so
moving the app, or adding a second address, would leave people's writing
behind. For the same reason the installed app's `id`, `start_url` and
`scope` in `public/manifest.webmanifest` stay as they are. Staging is a
second address on purpose, for checking only: what is written there stays
there, apart from the live site's.

## Commands

```sh
npm run preview:cloudflare   # build, then serve it as Cloudflare will, at http://localhost:8787
npm run deploy:dry-run       # the deploy's checks and Wrangler's dry run for both sites; no account needed, uploads nothing
npm run deploy:preflight     # look for anything in the way on Cloudflare, for both sites; changes nothing
npm run deploy:staging       # check, build, publish to staging and check it; the live site isn't touched
npm run deploy               # the live step: only in the Deploy web app workflow, or for a first deploy
npm run deploy:verify -- https://staging.writer.fdn.md   # check a site from outside; changes and tags nothing
```

CI runs `npm run deploy:dry-run` on every pull request and push, on a
hosted runner as the deploy is: the guards against variables that change
Wrangler's target, the config checked against the two fixed sites,
staging's build, and Wrangler's dry run for each site, which must name that
site's Worker and build folder. "CI passed" needs it.

Options go after `--`, as in `npm run deploy:staging -- --worker-is-ours`.
Without it npm takes them as its own settings and the script never sees
them; the deploy and the check notice that and stop.

`npm run deploy:verify` checks the live site, or the address given, such as
staging or `http://localhost:8787` for the preview. It changes nothing and
tags nothing. `--commit <sha>`, `--version <x.y.z>` and `--build <stamp>`
add checks that the site runs that commit, version and build; `--wait` keeps trying while a deploy is
still spreading (see [Deploying](#deploying)). Among the checks: every
header `public/_headers` gives the page, `sw.js`, the manifest and a built
file must arrive as written there. A failed line names the check and the
header, never the value the server sent.
`tests/browser/cloudflare.spec.ts` checks headers, caching, `/api/*`, the
editors and export under the Content-Security-Policy, offline use and the
update notice against Cloudflare's local preview.

## Deploying

Deploys run from the **Deploy web app** workflow
(`.github/workflows/deploy-web.yml`), started by hand from the Actions tab on
`main`. It has three jobs, with a person between the first two:

1. **Staging** runs `npm run deploy:staging`:
   - the preflight for staging, and nothing is built or uploaded unless the
     way is clear;
   - a clean checkout of a commit on `main`'s own line, with full history
     (`main` is fetched first);
   - **CI passed** on this exact commit: the "CI passed" job of
     `.github/workflows/ci.yml` succeeded. Missing, still running, skipped
     or failed: it stops and says which;
   - the tag `web-<version>` isn't already on another commit (the version
     comes from git, so this is before the build);
   - the build, published to staging, then staging's full check: it must
     run this commit, version and build stamp. The Worker and address it
     publishes to are fixed in `scripts/wrangler.mjs` (`writer-staging` at
     `staging.writer.fdn.md`); a config that says otherwise is refused.

   It also compares with the live site and says, without stopping, if this
   version is older than the live one or changes the stored format: the
   Live job decides those. The build goes on to the Live job as an
   artifact named for this run and attempt, with a digest of all its files.
   The job's summary says: "Staging is at https://staging.writer.fdn.md and
   runs web-<version>. Try it, then approve the Live job.", and names the
   commit and build.

2. **Live** waits for a maintainer's approval: the time to
   [try staging](#what-to-try-on-staging). Then `npm run deploy`:
   - publishes the Staging job's artifact, taken by its id, as it is, and
     never builds: every file must give the digest the Staging job
     reported, and the page must name this commit and carry the build
     stamp staging reported;
   - checks again that staging serves exactly that build and passes its
     check (hours may have passed), and that the page, `sw.js`, the
     manifest and the entry script staging serves are, byte for byte, the
     ones it is about to upload;
   - refuses a version older than the live one, and a change of the stored
     format unless the run was started with **format change** ticked. This
     compares the known format numbers listed in `scripts/stored-formats.mjs`
     between the live commit and this one, nothing more. A format the live
     version doesn't have yet counts as no change. A new stored field
     or number, or a change to what is stored that doesn't raise one of
     them, is caught by review, not by this check;
   - notes the version live now (one Cloudflare version, at 100 %), to go
     back to, and makes sure it is exactly the version a deploy verified:
     its own tag and message on Cloudflare (set when it was published) name
     the version, commit and build the live site serves; that commit is
     GitHub's last successful `production` deployment; and its tag is on
     it. Otherwise it stops, unless the run was started with **accept live
     version** ticked, which takes that one version anyway and names its
     Cloudflare id, version, commit and build in the run (see
     [After a stopped deploy](#after-a-stopped-deploy));
   - prints the version to go back to, and the command to go back by hand,
     to its log;
   - tags the commit `web-<version>` and pushes the tag (a tag already on
     this commit counts as done, as when the same version is released
     again);
   - writes the version to go back to into its outputs and summary;
   - publishes (a dry run first, which must name `writer`), then checks the
     live site;
   - if that check fails, or publishing itself fails, tries to go back to
     exactly the version it noted (after a failed publish too, since a
     reading taken then could be out of date). Going back counts only when
     Cloudflare runs that version alone and the live site serves its
     commit and build again. That check leaves out the headers
     `public/_headers` gives: the checkout's file is the new version's,
     not the one gone back to. It tries twice; if neither succeeds, the run
     ends as `ROLLBACK FAILED`, with the command to go back by hand.

   If `main` has moved on during the wait, it still publishes its own
   commit, the one staging served, and says so.

3. **Outcome** writes the run's one line, also when the Live job never ran
   or was stopped.

Each job ends with one outcome, in its summary and, when the job fails, as
an error on the run's page:

| Outcome                           | What happened                                                                                                                                |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `STAGING CHECKED`                 | Staging runs the build and passed its check. The Live job waits for approval.                                                                |
| `VERIFIED`                        | The live site runs the new version and passed its check.                                                                                     |
| `STOPPED BEFORE LIVE`             | A check failed before the live site, or the approval was rejected or ran out, and the tag isn't on the commit. The live site wasn't touched. |
| `PUBLISH FAILED`                  | Publishing failed; the live site was set back to the version noted, and runs it.                                                             |
| `ROLLED BACK`                     | The new version failed its check on the live site, which is back on the version noted.                                                       |
| `ROLLBACK FAILED`                 | Going back failed too. The live site may still run the new version: the line gives the command to go back by hand.                           |
| `FAILED, NOTHING TO ROLL BACK TO` | A first deploy failed its check: there was nothing to go back to.                                                                            |
| `UNKNOWN`                         | The tag is on the commit, but no outcome from after publishing arrived. See [After a stopped deploy](#after-a-stopped-deploy).               |

GitHub's deployment record for each environment says how its job ended:
`production`'s is a success only when the live site was verified.

**The tag** `web-<version>` means: this commit passed CI and the full check
on staging, and its release to the live site was started. Whether it stayed
live is in that run and in the `production` deployment record. A tag is
never removed after a rollback.

**Waiting for a deploy to spread.** Just after a publish a site may still
serve the old version for a moment. So after publishing, and after going
back, the deploy first asks the site every 3 seconds which commit and build
its page names, for 90 seconds at most, until it is the one just published
(or gone back to) three reads in a row, since the edge can still flip back
to the old version after the first; one line in the log says how long it
waited. Then the full check runs, whether or not that commit showed up. If
it fails, the checks try again every 30 seconds, for 5 minutes at most; a
check still running then is stopped, its requests aborted, and counts as
failed. They try again only when every check has run and the only failures
are ones a deploy still spreading explains: the site serves a whole, older
build (answering 200, with a build stamp as the build writes it, and no
newer version), or a mix of such a build and the new one. In a mix the
page's addresses and `sw.js` can differ, and the page's script can be
missing (404). On the first publish to an address, which the deploy attaches
then, they also wait while the address doesn't answer at all: its DNS record
and certificate are new, and can take a few minutes. Any other failure ends
it at once.

**If the Live job itself is stopped** (cancelled, killed at its time
limit, or its runner lost), no rollback is attempted, and no job can say
for sure what the live site runs. Nor do its outputs reach the Outcome job:
GitHub sets a job's outputs only when the job ends on its runner. So the
Outcome job decides from what outlives the job: whether the tag
`web-<version>` is on the run's commit on GitHub. The Live job pushes the
tag just before its first write to the live site, and nothing is published
without it.

- No tag: the live site wasn't touched, `STOPPED BEFORE LIVE`.
- The tag, and an outcome from after publishing that arrived: that outcome.
- The tag, and no such outcome: `UNKNOWN`. The Outcome job then checks the
  live site itself (read-only) and says what it serves. It says `UNKNOWN`
  too when the tag is there from an earlier attempt or run on the same
  commit, since it can't tell those apart; the live site's check shows
  which version runs.

Before pushing the tag, the Live job prints to its log the Cloudflare
version to go back to and the command (`To go back by hand: npx wrangler
rollback <id> …`), so it is there even if the job dies later.

**Secrets.** The `staging` and `production` environments each hold the two
secrets, `CLOUDFLARE_API_TOKEN` (the deploy token) and
`CLOUDFLARE_ACCOUNT_ID`, and both require a maintainer's approval (see
[Setting up GitHub](#setting-up-github)). Workflows for pull requests never
see them. Each also holds the variable `WAITLIST_DATABASE_ID`, its site's
waitlist database (see [The waitlist](#the-waitlist)), `ACCOUNTS_DATABASE_ID`,
its database for [accounts](accounts.md), and `SYNC_BUCKET`, its bucket for
[locked files](locked-files.md), once there is one, and `SPEECH_BUCKET`, the
bucket with [dictation's files](#dictations-files).

**The live site is published only by the workflow.** From a checkout,
`npm run deploy` refuses, except for the [first deploy](#setting-up-an-account)
of a new account. `npm run deploy:staging`, the dry run, the preflight and
`npm run deploy:verify` work from a checkout, with the values set in the
environment for the one command. None of them ever goes in the repository.

The deploy also:

- refuses while `FADEN_FLAGS` is set, which would change the feature flags
  for everyone;
- is the only way to publish: never use `wrangler deploy` directly. When its
  output isn't a terminal, as in the workflow, Wrangler answers its own
  questions with yes: it takes over a custom domain or a DNS record that is
  in its way without asking. The preflight is what asks instead: nothing is
  uploaded unless the address is free or already this Worker's.

What Wrangler is given is decided by `scripts/wrangler.mjs`, not by the
environment it runs in: it gets only the deploy token, the account and
`PATH`, never reads a `.env` file, and writes no log file. The deploy reads
`wrangler.jsonc` once, accepts only the live site at its top level and
staging in `env.staging` (no other environment, no `account_id`, no
`compliance_region`), and writes that reading to the one file the dry run,
the upload and a rollback use, after checking the file against what was
read. It refuses to start while a variable such as `CLOUDFLARE_ENV`,
`WRANGLER_CI_OVERRIDE_NAME`, `CLOUDFLARE_API_BASE_URL` or a proxy
(`HTTPS_PROXY` and the like) is set, since those change which Worker
Wrangler publishes to, or which Cloudflare the preflight and the checks
reach.

Wrangler is pinned to one exact version, which runs with the token. Before
changing it, choose a release that is at least two weeks old.

## What to try on staging

Before approving the Live job, two minutes at https://staging.writer.fdn.md:

1. Open it, and make sure it is the build the Staging job's summary names:
   Settings → About shows the version; the page's source
   (`view-source:https://staging.writer.fdn.md/`) names the commit and the
   build in its `<meta name="commit">` and `<meta name="build">`. Or, from a
   checkout, with the three values from the summary:
   `npm run deploy:verify -- https://staging.writer.fdn.md --commit <sha> --version <x.y.z> --build <stamp>`.
2. Write something and reload: it's still there.
3. For a version that changes the stored format, open first the writing that
   staging stored under the previous version. Staging keeps its own storage
   from earlier deploys, so its writing is what this version converts first:
   the one real test of a format change before the live site.

Then approve the Live job, or reject it: the live site stays as it is, and
staging keeps the build that was tried.

## After a stopped deploy

When the Outcome job says `UNKNOWN`, the tag `web-<version>` is on the run's
commit but no outcome from after publishing arrived: the Live job may have
published, and nobody confirmed it. The line says what the live site serves
now. It names the version to go back to and its Cloudflare id when the Live
job's outputs arrived; otherwise open the Live job's log and find the line
`To go back by hand: npx wrangler rollback <id> …`, printed before the tag
was pushed. (If the tag was there from an earlier attempt or run on this
commit, this run may not have touched the live site at all: the live site's
check in the line shows which version runs.)

With the deploy token and account set for the commands, from a clean
checkout of `main`:

1. Check the live site: `npm run deploy:verify -- https://writer.fdn.md`.
2. If it runs the new version, go back to the version that was live before:
   `npx wrangler rollback <id> --message "Rolled back by hand: the Live job stopped"`.
   Then check again until it runs that version. That version ended a deploy
   as verified, so the next deploy can go ahead as usual.
3. Or, if you have checked by hand that the new version is good and want to
   keep it: the next deploy can't show it was verified, so start that one
   with **accept live version** ticked; the run names the exact version it
   accepts.

The first deploy made this way also needs **accept live version**: the
version live before it was published by the old workflow, whose Cloudflare
versions don't carry their commit and build. Check the live site first
(`npm run deploy:verify -- https://writer.fdn.md`).

## Versions

Each deploy has a version, such as `0.1.44`, shown in Settings → About. The
page names it, and the commit it was built from.

- The first two numbers are in `web-version.txt`. To start `0.2.0`, change it
  to `0.2` in a pull request. It can only go up.
- The last number counts `main`'s own commits (first-parent: a merged
  branch's commits don't count) since `web-version.txt` last changed. For the
  starting `0.1`, it counts them from the beginning of the history. The same
  commit always has the same version.

## Staging

https://staging.writer.fdn.md is the `staging` environment in
`wrangler.jsonc`: its own Worker, `writer-staging`, attached as a custom
domain in the same zone as the live site and served the same way. So the
zone's settings, and anything Cloudflare adds at the edge for the zone,
apply to staging as well, and its check can find them before the live site
changes. A `workers.dev` or preview address wouldn't show that. Rules
written for one address (redirect rules, Page Rules, cache rules) can still
differ between the two, which is why the preflight checks each address.

- **Publishing to it.** Every deploy goes through it first (see
  [Deploying](#deploying)). `npm run deploy:staging` does the same from a
  checkout; the live site isn't touched, and nothing is tagged.
- **Checking it.** `npm run deploy:verify -- https://staging.writer.fdn.md`.
- **The same build.** The deploy copies `dist/` to `dist-staging/` and adds
  two headers inside the `/*` rule of its `_headers` (`scripts/staging.mjs`).
  Every other file is the same, byte for byte. (A second `/*` rule would
  replace the first, and staging would lose the Content-Security-Policy and
  the rest.)
- **Two more headers**, and nothing else different: `X-Robots-Tag` with
  `noindex, nofollow`, so search engines leave it out, and `X-Faden-Site`
  with `staging`, so anyone looking at the headers can tell. The check
  makes sure that staging sends both, with every header `_headers` gives
  the page, `sw.js`, the manifest and a built file, and that no other
  address sends either.
- **Its own storage.** It is another address, so its browser storage, offline
  worker and installed app are its own. It holds whatever build was
  published there last.
- **Its own certificate.** Cloudflare's free Universal SSL covers `fdn.md`
  and one level below it. Attaching a Worker custom domain makes an Advanced
  Certificate for that name, also two levels down, with no Advanced
  Certificate Manager subscription
  ([Cloudflare's documentation](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)).

## The waitlist

`POST /api/waitlist` (`cloudflare/waitlist.js`) adds a writer to the
waitlist for the accounts and sync to come. It keeps one row per email in a
Cloudflare D1 database: the email in lower case, the first and last name,
when they joined, and whether from the web app or the desktop app. No IP
address, no browser identification, no writing.

**Confirming the address.** A new entry is unconfirmed. The Worker sends
one email, from `hello@fdn.md` ("Faden", replies to `contact@fdn.md`), with
a link to `/api/waitlist/confirm?token=…` and a few lines; no name. Only the
token's SHA-256 is stored, one row per link in `waitlist_token`. Opening
the link confirms and shows a small page that says so; a mail program
checking the link confirms too. Each link is valid for 7 days, and a newer
one doesn't stop an older one. Joining again while unconfirmed starts the entry's 7 days
afresh (`added_at` is the latest join) and sends a new link, unless one
was sent in the last 24 hours (`sent_at`): then it answers `sent-recently`
and sends nothing. The account menu's "Send the email again" opens the form
filled in, for this.

**When the email goes out later.** In any 24 hours the site sends only a
limited number of these emails, to everyone together (`EMAILS_AT_MOST`),
counted in `waitlist_token`. Past that, or when AhaSend doesn't take an
email, the entry waits: unconfirmed, with no `sent_at`. Joining then answers
`"email":"later"`. Every hour the Worker's scheduled run sends to those
waiting, in the order they first joined, as far as the limit allows; one that
AhaSend refuses is tried again an hour later and doesn't hold up the others.
Someone who joins meanwhile leaves room for them. A link and its entry's
`sent_at` are written in one transaction before the email goes out, so nobody
gets two at once.

Every hour the scheduled run also deletes links older than 7 days and the
entries left unconfirmed for 7 days since their latest join, or since their
email if that went out later. The email goes out through AhaSend's HTTPS API (AhaSend
B.V., the Netherlands; `cloudflare/email.js`, `sendEmail`: the one function
to change for another provider), with open and click tracking off and
AhaSend keeping the message for one day. The Worker needs two secrets,
`AHASEND_ACCOUNT_ID` and `AHASEND_API_KEY` (see
[Setting up the waitlist](#setting-up-the-waitlist)); without them joining
answers `503` and nothing is stored.

**Asking whether it was confirmed.** The app sends a random key with each
join and keeps it on the device. Only the key's SHA-256 is stored, one row
per join in `waitlist_key`, so every device that joined can ask; the newest
5 of an email are kept, and the scheduled run deletes them with their entry.
`GET /api/waitlist/status`, with the key in the `X-Waitlist-Key` header,
answers `200 {"status":"confirmed"}` or `{"status":"pending"}`, and `404
{"status":"not-found"}` when no entry has that key. It takes no email, and
counts against the same limit as joining. The app asks as it starts and
as the account menu opens, at most once a minute, until it has an answer.

The email and the confirm page show the waitlist's window-light photo and
the app's icon from `public/email/`, served by the site itself at the same
address for everyone (nothing in them says who an email went to), and
kept out of the offline worker's files.

The local server (`npm start`, and previews of a branch) has a stand-in
waitlist kept in memory: it sends no email, but logs the link and lists
each email at `/api/waitlist/outbox`, so joining can be clicked through to
the confirm page.

| Answer                                   | When                                                                                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `201 {"status":"added"}`                 | A new or still unconfirmed entry, its email sent; or the hidden `website` field was filled (nothing stored).                                    |
| `201 {"status":"added","email":"later"}` | As above, but the email goes out later by itself. An app from before this reads it as added.                                                    |
| `200 {"status":"sent-recently"}`         | Still unconfirmed, and an email went out less than a day ago. Nothing is sent; the dialog says to check the spam folder and ask again tomorrow. |
| `200 {"status":"already"}`               | The email is confirmed already. Nothing changes.                                                                                                |
| `400 {"error": …}`                       | Missing or invalid names or email.                                                                                                              |
| `403 {"error": …}`                       | Sent from a page on another site.                                                                                                               |
| `429 {"error": …}`                       | More than 5 requests a minute from one address.                                                                                                 |
| `503 {"error": …}`                       | No database or email binding, the database belongs to the other site or has no tables yet, or no secrets for sending are set.                   |

The desktop app's page is `faden://app` and sends to
`https://writer.fdn.md/api/waitlist`: that origin alone gets CORS headers,
and its content security policy already allows `https:`. The web app sends
to its own address. The limit on requests is Cloudflare's rate-limiting
binding, keyed by the visitor's address in Cloudflare's memory; nothing of
it is stored.

**Each site has its own database**: `faden-waitlist` for the live site and
`faden-waitlist-staging` for staging. Their ids aren't in the repository:
the deploy binds a database only when the GitHub environment's variable
`WAITLIST_DATABASE_ID` is set (`scripts/wrangler.mjs`, `waitlistBinding`),
and the run's log says which. Without it the Worker is published as before,
and `/api/waitlist` answers `503`. So the app can be deployed before the
databases exist, and a fork deploys without anyone's database. With the id
given, Wrangler binds the database as it is and asks Cloudflare nothing
about it: the deploy token needs no D1 permission. The id isn't a secret
(it works only with a token for the account), but it is never printed.

### Setting up the waitlist

Once, from a maintainer's computer, with Wrangler logged in to the account
(`npx wrangler login`) or a token with **Account · D1 · Edit**:

1. Create the two databases, in the EU if the waitlist should stay there
   (a database's location can't change later):

   ```sh
   npx wrangler d1 create faden-waitlist --jurisdiction eu
   npx wrangler d1 create faden-waitlist-staging --jurisdiction eu
   ```

   Each prints its `database_id`. Don't add it to `wrangler.jsonc`.

2. Create the tables in each, and write which site each database belongs
   to:

   ```sh
   npx wrangler d1 execute faden-waitlist --remote --file cloudflare/migrations/0001_waitlist.sql
   npx wrangler d1 execute faden-waitlist --remote --file cloudflare/migrations/0002_confirm.sql
   npx wrangler d1 execute faden-waitlist --remote --file cloudflare/migrations/0003_status.sql
   npx wrangler d1 execute faden-waitlist --remote --command "INSERT INTO site (name) VALUES ('live')"
   npx wrangler d1 execute faden-waitlist-staging --remote --file cloudflare/migrations/0001_waitlist.sql
   npx wrangler d1 execute faden-waitlist-staging --remote --file cloudflare/migrations/0002_confirm.sql
   npx wrangler d1 execute faden-waitlist-staging --remote --file cloudflare/migrations/0003_status.sql
   npx wrangler d1 execute faden-waitlist-staging --remote --command "INSERT INTO site (name) VALUES ('staging')"
   ```

   A database made before `0002_confirm.sql` existed needs only that file,
   staging first. Both sites' databases got it while still empty, before
   the waitlist's first real sign-up: an entry from before it would have
   no confirmation and be deleted by the daily run.

   A database made before `0003_status.sql` existed needs only that file,
   staging first, and before the Worker that uses it is deployed: until
   then, joining answers `503`.

   The Worker writes only to a database whose `site` names the site it
   runs as (`vars.SITE` in `wrangler.jsonc`). So if an environment is given
   the other site's id by mistake, its waitlist answers `503` and nothing
   is written to the other list; the deploy itself can't tell, as it asks
   Cloudflare nothing about the database.

3. **Sending the email, with AhaSend.** In AhaSend's dashboard, under
   Domains → Add Domain, add `fdn.md`, publish the DNS records its domain
   page shows (in Cloudflare's DNS for `fdn.md`), and wait for "Ready to
   send" after Check DNS. Leave open and click tracking off in Account
   Settings (each email asks for them off as well). Then, under
   Credentials → Add → API Key v2, make two keys in Production mode,
   scoped to `fdn.md` (`messages:send:{fdn.md}`, with the braces): one named for the live
   site, one for staging, so either can be revoked alone. Each is shown
   once. Give each Worker its secrets, from the repository root:

   ```sh
   npx wrangler secret put AHASEND_ACCOUNT_ID
   npx wrangler secret put AHASEND_API_KEY
   npx wrangler secret put AHASEND_ACCOUNT_ID --env staging
   npx wrangler secret put AHASEND_API_KEY --env staging
   ```

   Each asks for the value (the account id is in AhaSend's account
   settings). Secrets stay with the Worker across deploys, so the deploy
   and its token never see them; this is done once, and again only to
   change a key. Without them joining answers `503` and nothing is
   stored.

4. In GitHub, under Settings → Environments, add the variable (not a
   secret) `WAITLIST_DATABASE_ID`: in `production` the id of
   `faden-waitlist`, in `staging` the id of `faden-waitlist-staging`.
   `npx wrangler d1 list` shows both ids again.
5. Deploy as usual. The Staging job's log says "The waitlist's database is
   bound". Then, on staging, join with a made-up name and an address you
   own, confirm it from the email, and find it with the query below on
   `faden-waitlist-staging`.

The deploy token needs nothing more. A later migration goes in
`cloudflare/migrations/` with the next number, and is applied the same way,
to staging first.

### Reading the list and removing someone

With the same login, never with the deploy token:

```sh
# Everyone confirmed, oldest first (only they count)
npx wrangler d1 execute faden-waitlist --remote --command "SELECT email, first_name, last_name, added_at, confirmed_at, source FROM waitlist WHERE confirmed_at IS NOT NULL ORDER BY added_at"

# How many
npx wrangler d1 execute faden-waitlist --remote --command "SELECT COUNT(*) FROM waitlist WHERE confirmed_at IS NOT NULL"

# Remove someone who asks (the email in lower case): keys and links first,
# then the entry, in one command (D1 takes no BEGIN or COMMIT)
npx wrangler d1 execute faden-waitlist --remote --command "DELETE FROM waitlist_key WHERE email = 'name@example.com'; DELETE FROM waitlist_token WHERE email = 'name@example.com'; DELETE FROM waitlist WHERE email = 'name@example.com'"
```

What writers are told about the waitlist is in
[PRIVACY.md](../../PRIVACY.md#privacy-notice); change it together with
what is stored or how long.

Answer a request to be removed within a month (Art. 12 (3) GDPR), and say
when it is done. Don't copy the list anywhere it isn't needed. D1 keeps
its own restore points for 30 days ("Time Travel"): a removed row is gone
from them after that.

## Dictation's files

The speech engine and its languages, 17 files and about 420 MB together, are
served at `/speech/1/…` from a bucket on Cloudflare R2. What they are is in
[speech/README.md](../../speech/README.md). Both sites use one bucket: it
holds nothing of any writer, and the Worker only reads it.

**Everything in this bucket is public.** Anyone can read whatever is put into
it, and browsers may keep it for a year. Put nothing else there.

| Answer | When                                                                                                |
| ------ | --------------------------------------------------------------------------------------------------- |
| `200`  | The file. Kept by browsers for a year; any page may read it, because the desktop app's page has to. |
| `404`  | The bucket has no such file.                                                                        |
| `503`  | No bucket is bound: `SPEECH_BUCKET` wasn't set for the deploy.                                      |

**Setting it up**, in this order. Dictation is offered to everyone, so on a
site without these files a writer who turns it on is told that the language
can't be downloaded right now. Nothing else depends on them.

1. Create the bucket, with Wrangler logged in to the account
   (`npx wrangler login`). Cloudflare may ask you to turn R2 on in the
   dashboard first:

   ```sh
   npx wrangler r2 bucket create faden-speech
   ```

   Leave its public access off: only the Worker reads it.

2. Put the files into `speech/files/1/` and upload them. It checks each
   file first and uploads nothing if one is wrong. It never replaces a file in
   the bucket: one that is the same is skipped, and one that differs stops it
   before anything is uploaded. It is safe to run again:

   ```sh
   npm run speech:check
   npm run speech:upload -- faden-speech
   ```

3. In GitHub, under Settings → Environments, add the variable (not a secret)
   `SPEECH_BUCKET` with the value `faden-speech` to `staging`, and to
   `production`.
4. Deploy. The Staging job checks `/speech/1/LICENSE.txt`, so a bucket that is
   missing or empty stops the run before the live site. Then check every
   file, which downloads all of them:

   ```sh
   npm run speech:check -- https://staging.writer.fdn.md
   npm run speech:check -- https://writer.fdn.md
   ```

5. Try dictation on staging: Settings → Dictation → **Use dictation**. The
   desktop app takes its languages from the live site.

The deploy token needs no permission for R2. To stop serving the files, remove
the variable and deploy: languages already downloaded go on working. To stop
offering dictation, turn its flag off in `src/flags.ts`.

**A changed file** gets a new number, never the old address: see
[speech/README.md](../../speech/README.md#changing-a-file). Upload before the
deploy that asks for it. Going back a version works as long as the old folder
is still in the bucket.

## How updates reach people

| Files                                                 | Cache-Control                                       |
| ----------------------------------------------------- | --------------------------------------------------- |
| `/assets/*` (names carry a content hash)              | `public, max-age=31536000, immutable`               |
| The page: `/`, `/index.html` and other page addresses | `no-cache, no-transform`                            |
| Everything else: `sw.js`, the manifest, icons         | `no-cache`                                          |
| `/speech/*` (dictation's files)                       | `public, max-age=31536000, immutable, no-transform` |
| `/api/*` (the waitlist too) and 404s                  | `no-store`                                          |

`no-transform` on the page is there for privacy, not caching: see
[Privacy](#privacy).

1. A deploy publishes a new build. Every change to the app changes `sw.js`.
2. An open app checks for a new `sw.js` when it opens, every 30 minutes, and
   when it gains focus or comes back into view, at most once every 10
   minutes.
3. The new version downloads in the background, and the app shows **Update
   available · Reload**. Nothing reloads by itself; Reload saves first.

While a deploy spreads, one visitor's requests can reach different versions.
Each build writes its version into both `index.html` and `sw.js`, and the
offline worker installs an update only if the two match.

## Going back a version

When a deploy's live check fails, the Live job tries to go back to the
version it noted, and says if it couldn't (see [Deploying](#deploying)). By
hand, Cloudflare keeps the last 100 versions:

- `npx wrangler rollback <id> --message "<why>"` returns to that version;
  `npx wrangler versions list` shows them. Without an id it returns to the
  version before the current one, which may not be the one you mean.
- Or in the Cloudflare dashboard, under the Worker's deployments.

Open apps see the rollback as an update. A version older than the format of
someone's saved writing says so, and never writes over it: anyone who
opened a format-changing version before it was rolled back sees "saved by
a newer version" on the live site, and can't save there until a newer
version is live. The run's summary says so when it happens.

## Setting up GitHub

Once, in the repository's settings, under Environments:

- **`production`**: required reviewers (a maintainer), deployment branches
  `main` only, the two secrets `CLOUDFLARE_API_TOKEN` and
  `CLOUDFLARE_ACCOUNT_ID`, and the variable `WAITLIST_DATABASE_ID` (see
  [The waitlist](#the-waitlist)) and `SPEECH_BUCKET` (see
  [Dictation's files](#dictations-files)).
- **`staging`**: the same: required reviewers, deployment branches `main`
  only, the same two secrets, staging's own `WAITLIST_DATABASE_ID`, and
  `SPEECH_BUCKET`.
- On both, **Allow administrators to bypass configured protection rules**
  off: the approvals below hold only if no one can skip them.

So a deploy asks for two approvals: when the Staging job starts, and before
the Live job. The first can't be left out without opening a way to the live
site: Cloudflare can't limit a token to one Worker, so the token in
`staging` can publish, replace or delete the live Worker too. Without a
reviewer on `staging`, any run of the workflow from `main` hands that token
to code no one approved: a change on `main` to the workflow, to the deploy
scripts, or to a dependency that runs in the Staging job is enough, and a
passing "CI passed" doesn't stop a change like that. With the reviewer,
nothing gets the token before a person has looked at the run.

## Setting up an account

What a new Cloudflare account and domain need before the first deploy.
Staging is set up first, then the live site.

1. **The domain** in the account, active. The free plan is enough.
2. **Tokens**, each with an expiry date, and limited to this account or
   zone:
   - A **deploy token** with **Account · Workers Scripts · Edit**. That is
     enough for later deploys. The first deploy also attaches the custom
     domain, which needs **Zone · Workers Routes · Edit** for the zone as
     well: add it for the first deploy, and remove it afterwards.
   - A **setup token**, used only by the preflight, never by Wrangler
     (`CLOUDFLARE_SETUP_TOKEN`; `npm run deploy` keeps it from Wrangler).
     For the zone: **Zone · Read**, **DNS · Read**, **Workers Routes ·
     Read**, **Zone Settings · Edit**, **Bot Management · Edit**, **Single
     Redirect · Edit**, **Cache Rules · Read** and **Page Rules · Read**
     (the Edit ones for the settings below). For the account: **Cloudflare
     Pages · Read** and **Account Settings · Read** (for Web Analytics).
     Revoke it after the first deploy has been verified.

   With these two tokens the preflight can check everything, and shows no
   `?`. `npm run deploy:preflight` names any permission it misses.

3. **http to https before the first deploy**, with Always Use HTTPS, or the
   redirect rules for both addresses, the live site's and staging's (see
   [Making the changes through the API](#making-the-changes-through-the-api)):
   the browser keeps writing from the two apart, and the preflight in step
   5 checks both addresses.
4. **Settings that would add cookies or scripts, or delay updates, off**:
   Bot Fight Mode, Rocket Loader, Email Address Obfuscation and Web
   Analytics; Browser Cache TTL set to respect existing headers; no cache
   rule or Page Rule for the app's address.
5. **Run the preflight.** It only reads, and prints no token or ID. Each
   check says `ok`, `STOP` (something is in the way or set wrong) or `?` (it
   couldn't check). Go on only with no `STOP`, and with every `?` checked by
   hand. Nothing in the way means: no Worker or Pages project with the
   Worker's name or address, no DNS record for the address, and no Workers
   route that matches it. It checks the live site and staging, one after
   the other.
6. **Staging**: [Setting up staging](#setting-up-staging), steps 4 to 6.
7. **The first live deploy**, from the same checkout, with both tokens and
   the deploy token still holding Workers Routes · Edit:
   `npm run deploy -- --first-deploy`. It publishes the build
   `npm run deploy:staging` made and staging serves (it never builds), after
   checking staging again. There is no earlier version to go back to: if
   its check fails, the run says what to do. If the Worker was uploaded but
   its address couldn't be attached, the next try stops at the Worker name;
   once you are sure that Worker came from this deploy, use
   `npm run deploy -- --first-deploy --worker-is-ours`. It goes on even
   though that first try already made a deployment of the Worker, and
   there is still nothing to go back to. If the preflight then stops at the
   DNS record ("there is a DNS record for writer.fdn.md"), the first try
   left the record but not the custom domain. Attach the domain to the
   Worker by hand (Cloudflare dashboard → Workers → `writer` → Settings →
   Domains & Routes → Add → Custom domain, `writer.fdn.md`), which uses the
   record, and run the preflight again: the address now belongs to the
   Worker. Only if you are sure no one else made that record, deleting it
   and trying again works too.
8. **Take back what was only for set-up**: remove Workers Routes · Edit from
   the deploy token, and revoke the setup token. Later deploys run from the
   workflow.

### Setting up staging

Once, from a maintainer's computer: for a new account as part of
[Setting up an account](#setting-up-an-account), or for a live site set up
before staging existed:

1. **A setup token**, made as in step 2 of
   [Setting up an account](#setting-up-an-account), with an expiry date.
   The one from the live site's set-up was revoked after it.
2. **http to https.** Nothing to do while Always Use HTTPS is on, or if
   staging's redirect rule was added in step 3 of
   [Setting up an account](#setting-up-an-account). Otherwise add it now
   (see [Making the changes through the API](#making-the-changes-through-the-api)).
3. **Nothing in the way.** `npm run deploy:preflight`, with the deploy token
   and the setup token, shows no `STOP` and no `?` for
   `staging.writer.fdn.md`: no Worker named `writer-staging`; no DNS record,
   Workers route or Pages project for the address; and http sent to https.
4. **The deploy token** gets **Zone · Workers Routes · Edit** for `fdn.md`
   for now: attaching a custom domain needs it, as on the first deploy.
5. `npm run deploy:staging`, with both tokens. It creates `writer-staging`,
   attaches the address (Cloudflare adds its DNS record and certificate),
   and checks it. If the Worker was uploaded but its address couldn't be
   attached, try again with `npm run deploy:staging -- --worker-is-ours`
   once you are sure that Worker came from this deploy. If the preflight
   then stops at the DNS record, attach `staging.writer.fdn.md` to
   `writer-staging` by hand in the dashboard, as for the live site
   ([Setting up an account](#setting-up-an-account), step 7).
6. **The certificate**: SSL/TLS → Edge Certificates lists one for
   `staging.writer.fdn.md`. If the zone has CAA records, they must allow
   Cloudflare's certificate authorities. If the name doesn't resolve on
   your computer just after set-up, ask a public resolver (for example
   `dig @1.1.1.1 staging.writer.fdn.md`) before concluding anything: your
   computer may still remember that the name didn't exist a moment ago.
7. **Take back what was only for set-up**: remove Workers Routes · Edit from
   the deploy token, and revoke the setup token. From then on the deploy
   token alone is enough for staging too.

### Making the changes through the API

The same settings can be changed through Cloudflare's API at
`https://api.cloudflare.com/client/v4`, with the setup token in an
`Authorization: Bearer …` header. `{zone_id}` is the `id` in the answer to
`GET /zones?name=fdn.md`. Note each current value before changing it, run the
preflight afterwards, and keep IDs out of files.

```http
PATCH /zones/{zone_id}/settings/always_use_https    {"value": "on"}
PATCH /zones/{zone_id}/settings/rocket_loader       {"value": "off"}
PATCH /zones/{zone_id}/settings/email_obfuscation   {"value": "off"}
PATCH /zones/{zone_id}/settings/browser_cache_ttl   {"value": 0}
PUT   /zones/{zone_id}/bot_management               {"fight_mode": false, "enable_js": false}
```

`0` means "Respect Existing Headers". Compare `GET /zones/{zone_id}/bot_management`
before and after the last one.

Without Always Use HTTPS, this redirect rule sends http to https for the
live site. The preflight looks for exactly this rule:

```json
{
  "ref": "writer_https",
  "description": "writer.fdn.md: http to https",
  "expression": "(http.request.full_uri wildcard r\"http://writer.fdn.md/*\")",
  "action": "redirect",
  "action_parameters": {
    "from_value": {
      "target_url": {
        "expression": "wildcard_replace(http.request.full_uri, r\"http://writer.fdn.md/*\", r\"https://writer.fdn.md/${1}\")"
      },
      "status_code": 301,
      "preserve_query_string": true
    }
  }
}
```

Staging's rule, the same with its own address:

```json
{
  "ref": "writer_staging_https",
  "description": "staging.writer.fdn.md: http to https",
  "expression": "(http.request.full_uri wildcard r\"http://staging.writer.fdn.md/*\")",
  "action": "redirect",
  "action_parameters": {
    "from_value": {
      "target_url": {
        "expression": "wildcard_replace(http.request.full_uri, r\"http://staging.writer.fdn.md/*\", r\"https://staging.writer.fdn.md/${1}\")"
      },
      "status_code": 301,
      "preserve_query_string": true
    }
  }
}
```

The first redirect rule that matches wins, so the two rules must come before
any other. Between themselves the order doesn't matter, as each matches only
its own address, so adding either one in first place is always right. First
ask whether the zone has redirect rules:
`GET /zones/{zone_id}/rulesets/phases/http_request_dynamic_redirect/entrypoint`.

- **It has a list (200):** add the rule in first place, with the `id` from
  that answer: `POST /zones/{zone_id}/rulesets/{ruleset_id}/rules`, with the
  rule plus `"position": {"index": 1}`. Never `PUT` the list: that replaces
  every rule in it.
- **It has none (404):** create the list with the rule:
  `POST /zones/{zone_id}/rulesets` with
  `{"name": "Redirects", "kind": "zone", "phase": "http_request_dynamic_redirect", "rules": [<the rule>]}`.

## Privacy

The app loads only its own files. The Content-Security-Policy allows
scripts, styles and fonts only from its own address. The only other requests
are ones the writer causes: pictures in a document that point to the web,
**Include web images** in Export, links the writer opens, and requests to
the AI service the writer set up in Settings → AI (**Connect** and the
list of models there, a check of a saved OpenRouter key and OpenRouter's
list of models when Settings → AI first shows that key, and a proofread
the writer starts): OpenRouter, or another service at the address the
writer typed. For that, `connect-src`
allows any https address, and `http://localhost` and `http://127.0.0.1` for
a model on the writer's own computer.
`npm run deploy:verify` checks that the site sets no cookies and that
nothing was added to the page.

The page is sent with `Cache-Control: no-cache, no-transform`.
`no-transform` tells Cloudflare not to change the page on its way to the
browser. Without it, Cloudflare added its Web Analytics script to the page
for some visitors outside the European Union, although Web Analytics reads as
switched off for the site. The Content-Security-Policy kept that script from
running, but the page was no longer only the app's own. Cloudflare documents
that it doesn't add the script to a page with this header. The header is
set in `public/_headers` for `/index.html` and in `cloudflare/worker.js` for
`/` and the other page addresses. The app's other files don't need it:
Cloudflare adds the script only to HTML pages.

The header also stops Cloudflare from compressing the page itself, so the
page may arrive uncompressed. It is under 1 KB, so that adds at most about
550 bytes to a load.
