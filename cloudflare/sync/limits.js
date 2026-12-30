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
export const rowsFor = (row) => (row ? 8 : 4);
/** For the whole site on one day. The rest of what the database's plan allows
 *  is for clearing up and signing in. */
export const SITE_ROWS = 60_000;

/** After each restore the numbers of the versions start this much higher. */
export const RESTORE_STEP = 2 ** 32;
