// How much an account and the whole site may write, and what each request
// costs. The same limits are in the statement that decides (statements.js):
// here is what a device is told, there is what counts.

export const DAY = 24 * 60 * 60_000;
export const dayOf = (now) => Math.floor(now / DAY);

/** A locked item: the least is a format, a nonce and a tag. */
export const LEAST = 29;
export const MOST = 10_000_000;

/** The space of an account. Each item counts as this much at least, also one
 *  that is deleted. */
export const SPACE = 100_000_000;
export const LEAST_SPACE = 1000;
export const spaceOf = (row) => (row ? Math.max(LEAST_SPACE, row.size) : 0);

/**
 * An account's allowance refills all the time. It is kept as the time until
 * which it is used up: a request moves that on by what it costs, and is
 * refused if it would be further ahead of now than this.
 *
 * Rows of the database: one each 1,250 ms, and 40,000 at once.
 * Bytes: 6 each ms, and 500,000,000 at once.
 */
export const ROW_TIME = 1250;
export const ROWS_AHEAD = 40_000 * ROW_TIME;
export const BYTES_AHEAD = Math.floor(500_000_000 / 6);
/** Whole numbers, worked out here: D1 takes every number as a fraction. */
export const byteTime = (bytes) => Math.ceil(bytes / 6);

/** The rows a save writes. A first one replaces nothing. */
export const NEW_ROWS = 4;
export const CHANGE_ROWS = 8;
/** For each version that a deletion names, or a request that only names. */
export const NAME_ROWS = 2;
/** The hourly run: for each version it empties, and each file or row it finds
 *  left over. */
export const EMPTY_ROWS = 6;
export const LEFT_ROWS = 4;
/** And for each deleted file that has no versions. */
export const NONE_ROWS = 2;
/** For the whole site on one day. The rest of what the database's plan allows
 *  is for signing in. The hourly run may go on a little longer, so that
 *  clearing up isn't kept from its turn. */
export const SITE_ROWS = 60_000;
export const RUN_ROWS = 75_000;

/** How many versions one request may name. */
export const NAMES = 1000;
/** The versions of a deleted file stay this long, for a deletion that is taken
 *  back on another device. */
export const VERSIONS_STAY = 30 * DAY;
/** A replaced file stays this long: a day more than the database can be put
 *  back (7 days on Cloudflare's free plan, 30 on the paid one). */
export const COPIES_STAY = 8 * DAY;
/** The mark of a deleted account stays this long. */
export const MARKS_STAY = 31 * DAY;

/** After each restore the numbers of the versions start this much higher. */
export const RESTORE_STEP = 2 ** 32;
