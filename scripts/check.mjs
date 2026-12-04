// Runs the project's checks, locally; README: "Which check to run".
//
//   npm run check                    every check
//   npm run check:quick              without browser and desktop tests
//   npm run check:quick -- goals settings
//                                    plus the spec files with these names in
//                                    their path, in all three browsers
//   npm run check:quick -- --affected [names]
//                                    plus the spec files the changes since
//                                    the merge base with origin/main affect
//                                    (scripts/affected-specs.mjs)
//
// scripts/check-supervisor.mjs waits for this check's turn
// (scripts/check-queue.mjs). The checks themselves are in
// scripts/run-check.mjs, a process of its own: however that ends, this one
// ends whatever it left running before the next check may start.
import { readdirSync } from "node:fs";
import path from "node:path";
import { check } from "./check-supervisor.mjs";
import { specFiles } from "./spec-files.mjs";

try {
  const root = path.resolve(import.meta.dirname, "..");
  // The app is checked as writers get it; tests turn on the flags they need.
  delete process.env.FADEN_FLAGS;
  const args = process.argv.slice(2);
  const names = args.filter((a) => !a.startsWith("-"));
  const options = args.filter((a) => a.startsWith("-"));
  const quick = options.includes("--quick");
  const affected = options.includes("--affected");
  const unknown = options.find((o) => o !== "--quick" && o !== "--affected");
  if (unknown) throw new Error(`Unknown option ${unknown}`);
  if (names.length && !quick)
    throw new Error(
      "The full check runs every spec file already; name spec files only with check:quick.",
    );
  if (affected && !quick)
    throw new Error(
      "The full check runs every spec file already; use --affected only with check:quick.",
    );
  const specs = specFiles(
    names,
    readdirSync(path.join(root, "tests/browser"), { recursive: true })
      .filter((file) => /\.(spec|test)\.[cm]?[jt]sx?$/.test(file))
      .map((file) => `tests/browser/${file.replaceAll(path.sep, "/")}`),
  );
  process.exitCode = await check({
    root,
    name: quick ? "a quick check" : "a full check",
    command: [
      path.join(root, "scripts/run-check.mjs"),
      // With --affected, run-check.mjs chooses the specs once it is this
      // check's turn, from the code its snapshot covers.
      ...(quick
        ? ["--quick", ...(affected ? ["--affected"] : []), ...specs]
        : []),
    ],
  });
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
// Signal handlers and the queue's lock would keep it open.
process.exit();
