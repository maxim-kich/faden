-- What an account needs for its keys, and for adding a device
-- (cloudflare/account/keys.js and pairing.js). Applied by hand, once per
-- database, after 0001_accounts.sql; see docs/maintainers/accounts.md.
--
-- Bytes are kept as hex. docs/development/encryption.md says what each is.

-- All four are NULL until the first device sets them, together.
ALTER TABLE account ADD COLUMN key_set TEXT;
-- The account key, locked with the writer's recovery key.
ALTER TABLE account ADD COLUMN recovery TEXT;
-- Its number, read from it by the Worker. It only ever goes up.
ALTER TABLE account ADD COLUMN recovery_number INTEGER;
-- Of the proof that a device has the account key.
ALTER TABLE account ADD COLUMN proof_hash TEXT;

-- Adding a device: its messages, for ten minutes. One per account; a new one
-- takes the place of the last.
CREATE TABLE IF NOT EXISTS pairing (
  account_id TEXT PRIMARY KEY NOT NULL REFERENCES account (id),
  id TEXT NOT NULL UNIQUE,
  -- session.id of the device that is added, and of the one that answered.
  new_device TEXT NOT NULL,
  old_device TEXT,
  made_at INTEGER NOT NULL,
  message_1 TEXT NOT NULL,
  message_2 TEXT,
  message_3 TEXT,
  message_4 TEXT
);
CREATE INDEX IF NOT EXISTS pairing_made_at ON pairing (made_at);
