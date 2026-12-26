// Dictation's files: the speech engine and its languages, some tens of
// megabytes each, which the app downloads when the writer asks for a language
// (src/platform/speech/). They live in an R2 bucket and not in the build,
// under the same path as here: /speech/1/en.gz is the object "1/en.gz".
// scripts/speech-files.mjs puts them there. The number goes up when a file
// changes, so an address always gives the same bytes and is kept for a year.
//
// Everything in that bucket is public: whatever lies under a number is served
// to anyone who asks. Nothing but these files goes into it.
//
// The bucket is bound only where SPEECH_BUCKET was set for the deploy
// (scripts/wrangler.mjs). Without it every address answers 503, and the app
// tells the writer that the download can't be had now.
//
// Any page may read them: the desktop app's (faden://app) has to, and they
// are the same for everyone. Nothing about who asks is read or kept.
const always = {
  "Access-Control-Allow-Origin": "*",
  "X-Content-Type-Options": "nosniff",
};
const refuse = (status, text, headers) =>
  new Response(text, {
    status,
    headers: { ...always, "Cache-Control": "no-store", ...headers },
  });

export async function speech(request, env) {
  const head = request.method === "HEAD";
  if (!head && request.method !== "GET")
    return refuse(405, "Not allowed", { Allow: "GET, HEAD" });
  if (!env.SPEECH) return refuse(503, "Not set up here");
  const name = /^\/speech\/(\d+\/[\w.-]+)$/.exec(new URL(request.url).pathname);
  const file = name && (await env.SPEECH[head ? "head" : "get"](name[1]));
  if (!file) return refuse(404, "Not found");
  return new Response(head ? null : file.body, {
    headers: {
      ...always,
      // Packed files stay packed: the app checks and unpacks them itself.
      "Cache-Control": "public, max-age=31536000, immutable, no-transform",
      "Content-Type": name[1].endsWith(".txt")
        ? "text/plain; charset=utf-8"
        : "application/octet-stream",
      ETag: file.httpEtag,
    },
  });
}
