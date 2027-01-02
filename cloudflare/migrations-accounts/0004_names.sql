-- The writer's name, for their own devices (cloudflare/account/name.js).
-- Applied by hand, once per database, after 0003_items.sql; see
-- docs/maintainers/accounts.md.

-- Copied from the waitlist. Both are NULL until then, or if it has none.
ALTER TABLE account ADD COLUMN first_name TEXT;
ALTER TABLE account ADD COLUMN last_name TEXT;
