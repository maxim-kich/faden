import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Plugin, ResolvedConfig } from "vite";

/**
 * Writes sw.js for the built app in `outDir`: the service worker in
 * pwa/service-worker.js with the list of every built file and a version
 * taken from their contents, the response headers (_headers) and the worker
 * itself. The version is also stamped into index.html, so the worker can
 * tell its own page from another version's. Any change to the app changes
 * sw.js, which is how browsers notice a new deploy; an unchanged build
 * leaves it byte for byte the same, so nobody is asked to reload for
 * nothing. Running it again on the same files changes nothing; the browser
 * tests run it to make a new version.
 */
export async function writeServiceWorker(outDir: string) {
  const files = (
    await readdir(outDir, { recursive: true, withFileTypes: true })
  )
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(outDir, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/"),
    )
    .filter((file) => file !== "sw.js" && !file.endsWith(".map"))
    .sort();
  const page = path.join(outDir, "index.html");
  const html = (await readFile(page, "utf8")).replace(
    /<meta name="build" content="[^"]*" \/>/,
    "",
  );
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file);
    hash.update(
      file === "index.html" ? html : await readFile(path.join(outDir, file)),
    );
  }
  const template = await readFile(
    new URL("./service-worker.js", import.meta.url),
    "utf8",
  );
  hash.update(template);
  const version = hash.digest("hex").slice(0, 16);
  await writeFile(
    page,
    html.replace("<head>", `<head><meta name="build" content="${version}" />`),
  );
  await writeFile(
    path.join(outDir, "sw.js"),
    template.replace("self.__FADEN_VERSION__", JSON.stringify(version)).replace(
      "self.__FADEN_FILES__",
      JSON.stringify(
        files
          // Read by Cloudflare and never served, so it can't be cached;
          // it counts in the version, as the cached page keeps its headers.
          .filter((file) => file !== "_headers")
          // The licenses load only when a writer asks for them in Settings
          // → About (src/platform/licenses.ts), never with the app.
          .filter((file) => !/^(assets\/)?licenses(-[^/]+)?\.txt$/.test(file))
          // The scripted voices are for previews and tests
          // (src/platform/voice.ts): no writer's copy of the app has them.
          .filter((file) => !/^assets\/demoVoice-[^/]+\.js$/.test(file))
          // The waitlist dialog's photo loads with the dialog, never with
          // the app; offline the dialog does without it.
          .filter((file) => !/^assets\/waitlist-window-[^/]+\.webp$/.test(file))
          // The pictures of the waitlist's email and confirm page
          // (cloudflare/email.js, cloudflare/confirm-page.js): never the
          // app's.
          .filter((file) => !file.startsWith("email/"))
          .map((file) => "/" + file),
      ),
    ),
  );
}

/** Runs it after a production build. Development never gets a worker. */
export function serviceWorker(): Plugin {
  let config: ResolvedConfig;
  let written = false;
  return {
    name: "faden-service-worker",
    apply: "build",
    configResolved(resolved) {
      config = resolved;
    },
    writeBundle() {
      written = true;
    },
    // A build that failed wrote no page to stamp: let its own error show.
    closeBundle: () =>
      written
        ? writeServiceWorker(path.resolve(config.root, config.build.outDir))
        : undefined,
  };
}
