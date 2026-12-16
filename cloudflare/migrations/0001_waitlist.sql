-- The waitlist (cloudflare/waitlist.js). One row per writer: the email, in
-- lower case, is the key. No IP address, no browser identification, no
-- writing. Applied by hand, once per database; see
-- docs/maintainers/deploying-web.md.
CREATE TABLE IF NOT EXISTS waitlist (
  email TEXT PRIMARY KEY NOT NULL,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  -- When the writer joined: an ISO 8601 time in UTC.
  added_at TEXT NOT NULL,
  -- Which app they joined from: 'web' or 'desktop'.
  source TEXT NOT NULL CHECK (source IN ('web', 'desktop'))
);

-- Which site the database belongs to: one row, 'live' or 'staging', written
-- once when the database is set up. The Worker writes nothing unless it
-- matches the site it runs as (SITE in wrangler.jsonc), so a database bound
-- to the wrong site by mistake isn't written to.
CREATE TABLE IF NOT EXISTS site (
  name TEXT PRIMARY KEY NOT NULL CHECK (name IN ('live', 'staging'))
);
