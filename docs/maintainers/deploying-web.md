# Deploying the web app

The web app is served by Cloudflare at https://writer.fdn.md, as static
files with a small Worker. Cloudflare serves the built files and nothing
else: no accounts and no data on a server.

## What runs where

- **Workers static assets** serve `dist/`, the output of `npm run build`.
- **`cloudflare/worker.js`** runs only for addresses with no file of their
  own: `/` and other page addresses answer with the app's page; `/api` and
  `/api/*` answer `404` (reserved for a future API); anything else answers a
  plain `404`.
- **`wrangler.jsonc`** holds the settings, and **`public/_headers`** the
  response headers, including the Content-Security-Policy. The build copies
  `_headers` into `dist/`; Cloudflare reads it and never serves it.

| Setting                                     | Why                                                                                                                  |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `routes`: `writer.fdn.md`, `custom_domain`  | The app's one address.                                                                                               |
| `workers_dev: false`, `preview_urls: false` | No second address. Browser storage belongs to an address, so a second one would hold a separate copy of the writing. |
| `html_handling: "none"`                     | Files keep their names. The offline worker stores `/index.html`, which must not redirect to `/`.                     |
| `not_found_handling: "none"`                | Addresses with no file go to `cloudflare/worker.js`.                                                                 |
| `run_worker_first: ["/api", "/api/*"]`      | `/api` never belongs to the app.                                                                                     |
| `observability.enabled: false`              | No request logs are kept.                                                                                            |

**The address never changes.** Browser storage belongs to an address, so
moving the app, or adding a second address, would leave people's writing
behind. For the same reason the installed app's `id`, `start_url` and
`scope` in `public/manifest.webmanifest` stay as they are.

## Commands

```sh
npm run preview:cloudflare   # build, then serve it as Cloudflare will, at http://localhost:8787
npm run deploy:dry-run       # build, then show what would be uploaded (no account needed)
npm run deploy:preflight     # look for anything in the way on Cloudflare; changes nothing
npm run deploy               # build, check the way is clear, and publish
npm run deploy:verify        # check the live site from outside, then tag its version
```

`npm run deploy:verify -- http://localhost:8787` runs the same checks
against the preview. `tests/browser/cloudflare.spec.ts` checks headers,
caching, `/api/*`, the editors and export under the Content-Security-Policy,
offline use and the update notice against Cloudflare's local preview.

## Deploying

Deploys run from the **Deploy web app** workflow
(`.github/workflows/deploy-web.yml`), started by hand from the Actions tab on
`main`. Its job uses the `production` environment, which requires a
maintainer's approval and holds the two secrets: `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`. Workflows for pull requests never see them. The
workflow passes only the deploy token, so it is for later deploys: the first
deploy runs from a maintainer's computer (see
[Setting up an account](#setting-up-an-account)).

From a maintainer's computer, set the values in the environment for the one
command. None of them ever goes in the repository.

`npm run deploy`:

- deploys only a clean checkout of a commit on `main`'s own line, with full
  history, and fetches `main` first;
- refuses while `FADEN_FLAGS` is set, which would change the feature flags
  for everyone;
- runs the preflight first, and uploads nothing unless the way is clear.
  Always deploy with it, never with `wrangler deploy` directly: Wrangler
  replaces a Worker, domain or DNS record in its way without asking.

Then run `npm run deploy:verify`. It prints the version the site runs and,
when every check passes and the site runs this checkout's commit, tags that
commit `web-<version>` and pushes the tag. Just after a deploy the site may
still answer with the old version: wait a minute and run it again.

Wrangler is pinned to one exact version, which runs with the token. Before
changing it, choose a release that is at least two weeks old.

## Versions

Each deploy has a version, such as `0.1.44`, shown in Settings → About. The
page names it, and the commit it was built from.

- The first two numbers are in `web-version.txt`. To start `0.2.0`, change it
  to `0.2` in a pull request. It can only go up.
- The last number counts `main`'s own commits (first-parent: a merged
  branch's commits don't count) since `web-version.txt` last changed. For the
  starting `0.1`, it counts them from the beginning of the history. The same
  commit always has the same version.

## How updates reach people

| Files                                                 | Cache-Control                         |
| ----------------------------------------------------- | ------------------------------------- |
| `/assets/*` (names carry a content hash)              | `public, max-age=31536000, immutable` |
| The page: `/`, `/index.html` and other page addresses | `no-cache, no-transform`              |
| Everything else: `sw.js`, the manifest, icons         | `no-cache`                            |
| `/api/*` and 404s                                     | `no-store`                            |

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

Cloudflare keeps the last 100 versions.

- `npx wrangler rollback` returns to the version before the current one.
  `npx wrangler versions list` shows the others; `npx wrangler rollback <id>`
  picks one.
- Or in the Cloudflare dashboard, under the Worker's deployments.

Open apps see the rollback as an update. A version older than the format of
someone's saved writing says so, and never writes over it.

## Setting up an account

What a new Cloudflare account and domain need before the first deploy:

1. **The domain** in the account, active. The free plan is enough.
2. **Tokens**, each with an expiry date, and limited to this account or
   zone:
   - A **deploy token** with **Account · Workers Scripts · Edit**. That is
     enough for later deploys. The first deploy also attaches the custom
     domain, which needs **Zone · Workers Routes · Edit** for the zone as
     well: add it for the first deploy, and remove it afterwards.
   - A **setup token** for the zone, used only by the preflight, never by
     Wrangler (`CLOUDFLARE_SETUP_TOKEN`; `npm run deploy` removes it from
     Wrangler's environment). It reads the zone's settings, DNS records,
     routes and rules, and can change the settings below. Revoke it after
     the first deploy has been verified.

   `npm run deploy:preflight` names any permission it misses.

3. **http to https before the first deploy**, with Always Use HTTPS or a
   redirect rule: the browser keeps writing from the two apart.
4. **Settings that would add cookies or scripts, or delay updates, off**:
   Bot Fight Mode, Rocket Loader, Email Address Obfuscation and Web
   Analytics; Browser Cache TTL set to respect existing headers; no cache
   rule or Page Rule for the app's address.
5. **Run the preflight.** It only reads, and prints no token or ID. Each
   check says `ok`, `STOP` (something is in the way or set wrong) or `?` (it
   couldn't check). Go on only with no `STOP`, and with every `?` checked by
   hand. Nothing in the way means: no Worker or Pages project with the
   Worker's name or address, no DNS record for the address, and no Workers
   route that matches it.
6. **Deploy**, then **verify**. If the Worker was uploaded but its address
   couldn't be attached, the next try stops at the Worker name; once you are
   sure that Worker came from this deploy, use
   `npm run deploy -- --worker-is-ours`.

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

Without Always Use HTTPS, this redirect rule sends http to https. The
preflight looks for exactly this rule:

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

First ask whether the zone has redirect rules:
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
**Include web images** in Export, and links the writer opens.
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
