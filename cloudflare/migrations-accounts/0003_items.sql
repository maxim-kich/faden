-- What the server keeps of locked files (cloudflare/sync/). Applied by hand,
-- once per database, after 0002_devices.sql; see
-- docs/maintainers/locked-files.md.
--
-- The locked bytes themselves are in the bucket. Bytes here are hex.

-- After a restore the numbers of all versions start higher
-- (docs/maintainers/locked-files.md, Numbers). The bucket has the same number.
ALTER TABLE site ADD COLUMN restored INTEGER NOT NULL DEFAULT 0;
-- How many rows sync has written on this day, for the whole site.
ALTER TABLE site ADD COLUMN sync_day INTEGER NOT NULL DEFAULT 0;
ALTER TABLE site ADD COLUMN sync_rows INTEGER NOT NULL DEFAULT 0;
-- For the hourly run: how far its round through the bucket is, how many bytes
-- it has met there so far, and the day of its last report.
ALTER TABLE site ADD COLUMN sweep TEXT;
ALTER TABLE site ADD COLUMN sweep_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE site ADD COLUMN reported_day INTEGER NOT NULL DEFAULT 0;

-- The mark of the last request that was allowed to write.
ALTER TABLE account ADD COLUMN act TEXT;
-- Raised with each save: the order of the list of changes.
ALTER TABLE account ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
-- The space it uses, in bytes.
ALTER TABLE account ADD COLUMN used INTEGER NOT NULL DEFAULT 0;
-- Until when its allowance is used up, in rows and in bytes.
ALTER TABLE account ADD COLUMN rows_until INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account ADD COLUMN bytes_until INTEGER NOT NULL DEFAULT 0;

-- One row for each item: a file, a version of one, the folder list. Which of
-- them it is, the server doesn't know.
CREATE TABLE IF NOT EXISTS item (
  account_id TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('there', 'deleted', 'emptied')),
  -- The item's own key, locked.
  key TEXT NOT NULL,
  -- Names the file in the bucket, if the state is 'there'.
  save TEXT NOT NULL,
  size INTEGER NOT NULL,
  -- A locked deletion.
  locked TEXT,
  changed_at INTEGER NOT NULL,
  -- Of a version: the item of its file, once the file is deleted.
  file TEXT,
  -- Of a deleted file: when its versions are cleared.
  clear_at INTEGER,
  PRIMARY KEY (account_id, id)
) WITHOUT ROWID;
CREATE UNIQUE INDEX IF NOT EXISTS item_seq ON item (account_id, seq);
CREATE INDEX IF NOT EXISTS item_file ON item (account_id, file)
  WHERE file IS NOT NULL;
CREATE INDEX IF NOT EXISTS item_clear ON item (clear_at)
  WHERE clear_at IS NOT NULL;

-- Files in the bucket that were replaced. They stay for some days, for a
-- restore.
CREATE TABLE IF NOT EXISTS old_copy (
  account_id TEXT NOT NULL,
  id TEXT NOT NULL,
  save TEXT NOT NULL,
  since INTEGER NOT NULL,
  PRIMARY KEY (account_id, id, save)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS old_copy_since ON old_copy (since);

-- Accounts that were deleted, for a month: what is left of them in the bucket
-- may go. A file of an account that is in neither table is never touched.
CREATE TABLE IF NOT EXISTS gone (
  account_id TEXT PRIMARY KEY NOT NULL,
  at INTEGER NOT NULL
);
