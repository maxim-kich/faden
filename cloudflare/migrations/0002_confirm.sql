-- The waitlist's confirmation email (cloudflare/waitlist.js). Applied by
-- hand, once per database, after 0001; see docs/maintainers/deploying-web.md.
-- An entry counts only once its address is confirmed. For an unconfirmed
-- entry, added_at is its latest join; 7 days after it, the Worker's daily
-- run deletes the entry.
--
-- Applied to both databases while they were still empty, before the first
-- real sign-up: no entry from before has to be confirmed. An entry stored
-- without confirmation would count as unconfirmed and be deleted.

-- When the writer confirmed: an ISO 8601 time in UTC, or NULL.
ALTER TABLE waitlist ADD COLUMN confirmed_at TEXT;
-- When an email to confirm was last sent: an ISO 8601 time in UTC, or NULL.
-- Joining again sends another at most once in 24 hours.
ALTER TABLE waitlist ADD COLUMN sent_at TEXT;

-- One row per link sent: the SHA-256, in hex, of its token (the token
-- itself is only in the email), the email it confirms, and when it was
-- made. A link confirms for 7 days; the daily run deletes older rows.
CREATE TABLE IF NOT EXISTS waitlist_token (
  token_hash TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS waitlist_token_created_at ON waitlist_token (created_at);
