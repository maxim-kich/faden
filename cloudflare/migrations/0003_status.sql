-- The app's question whether a join was confirmed (GET /api/waitlist/status,
-- cloudflare/waitlist.js). Applied by hand, once per database, after 0002,
-- and before the Worker that uses it is deployed; see
-- docs/maintainers/deploying-web.md.

-- The SHA-256, in hex, of the random key the app sent with its latest join
-- (the key itself stays on that device), or NULL for an entry joined
-- without one. Deleted with the entry.
ALTER TABLE waitlist ADD COLUMN status_hash TEXT;
CREATE INDEX IF NOT EXISTS waitlist_status_hash ON waitlist (status_hash);
