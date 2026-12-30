-- The accounts (cloudflare/account/). A database of its own, apart from the
-- waitlist's. Applied by hand, once per database; see
-- docs/maintainers/accounts.md.
--
-- Times are milliseconds since 1970 (`_at`) or whole days (`_day`), in UTC.
-- `_hash` is never the thing itself: cloudflare/account/hashes.js says how
-- each is made.

-- Which site the database belongs to: one row, 'live' or 'staging', written
-- once when it is set up. The Worker uses no database that names another.
CREATE TABLE IF NOT EXISTS site (
  name TEXT PRIMARY KEY NOT NULL CHECK (name IN ('live', 'staging'))
);

CREATE TABLE IF NOT EXISTS account (
  -- 16 random bytes, as 32 hex digits.
  id TEXT PRIMARY KEY NOT NULL,
  -- The only place an address is kept.
  email TEXT NOT NULL UNIQUE,
  made_at INTEGER NOT NULL
);

-- One row per signed-in device.
CREATE TABLE IF NOT EXISTS session (
  token_hash TEXT PRIMARY KEY NOT NULL,
  -- Names the device in the writer's list: 16 random bytes, in hex.
  id TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL REFERENCES account (id),
  -- What the device calls itself, such as 'iPhone, Safari'.
  name TEXT NOT NULL,
  made_at INTEGER NOT NULL,
  -- Only the day is kept.
  seen_day INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS session_account ON session (account_id);
CREATE INDEX IF NOT EXISTS session_seen_day ON session (seen_day);

-- One row each time a code is asked for, whether an email goes out or not.
-- The limits are counted here, so the rows stay for a day.
CREATE TABLE IF NOT EXISTS attempt (
  id_hash TEXT PRIMARY KEY NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('sign-in', 'delete')),
  -- NULL for an invitation that was refused: it counts for the network only.
  address_hash TEXT,
  network_hash TEXT NOT NULL,
  -- The wider network around an IPv6 address; NULL for IPv4.
  wide_hash TEXT,
  -- NULL if no email goes out: then no code is right.
  code_hash TEXT,
  invite_hash TEXT,
  made_at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  -- Set once, by the request that entered the right code: the hash of the
  -- token it gets.
  won TEXT
);
CREATE INDEX IF NOT EXISTS attempt_address ON attempt (address_hash, made_at);
CREATE INDEX IF NOT EXISTS attempt_network ON attempt (network_hash, made_at);
CREATE INDEX IF NOT EXISTS attempt_wide ON attempt (wide_hash, made_at);
CREATE INDEX IF NOT EXISTS attempt_made_at ON attempt (made_at);

CREATE TABLE IF NOT EXISTS invite (
  code_hash TEXT PRIMARY KEY NOT NULL,
  -- To withdraw it without knowing its code: 16 random bytes, in hex.
  id TEXT NOT NULL UNIQUE,
  made_at INTEGER NOT NULL,
  -- How many sign-in codes were asked for with it.
  codes INTEGER NOT NULL DEFAULT 0,
  withdrawn INTEGER NOT NULL DEFAULT 0,
  -- The account made with it.
  used_by TEXT
);
CREATE INDEX IF NOT EXISTS invite_made_at ON invite (made_at);
