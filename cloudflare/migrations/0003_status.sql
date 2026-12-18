-- The app's question whether a join was confirmed (GET /api/waitlist/status,
-- cloudflare/waitlist.js). Applied by hand, once per database, after 0002,
-- and before the Worker that uses it is deployed; see
-- docs/maintainers/deploying-web.md.

-- One row per join that sent a key: the SHA-256, in hex, of the random key
-- the app sent (the key itself stays on that device), the email it joined
-- with, and when. Only the newest 5 of an email are kept, and they are
-- deleted with its entry.
CREATE TABLE IF NOT EXISTS waitlist_key (
  key_hash TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS waitlist_key_email ON waitlist_key (email);
