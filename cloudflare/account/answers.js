// What the account server answers: JSON, never kept anywhere on the way. An
// error is one word; the sentences for it are the app's.

export const HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

export const answer = (body, status = 200, more = {}) =>
  Response.json(body, { status, headers: { ...HEADERS, ...more } });

export const done = () => new Response(null, { status: 204, headers: HEADERS });

/** Thrown anywhere, this is the request's answer. */
export class Refused extends Error {
  constructor(status, error, more = {}) {
    super(error);
    this.status = status;
    this.more = more;
  }
}
export const refuse = (status, error, more) => {
  throw new Refused(status, error, more);
};
