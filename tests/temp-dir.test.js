import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { diskTempDir } from "../scripts/temp-dir.mjs";

test("a check gets its own temporary folder, gone when it ends", () => {
  const base = mkdtempSync(path.join(os.tmpdir(), "faden-temp-dir-"));
  try {
    const script = `
      import { existsSync } from "node:fs";
      import { diskTempDir } from ${JSON.stringify(new URL("../scripts/temp-dir.mjs", import.meta.url).href)};
      const dir = diskTempDir({ platform: "linux", env: {}, base: ${JSON.stringify(base)} });
      console.log(JSON.stringify([dir, existsSync(dir)]));`;
    const [dir, existed] = JSON.parse(
      execFileSync(process.execPath, ["--input-type=module", "-e", script]),
    );
    assert.equal(path.dirname(dir), base);
    assert.equal(existed, true);
    assert.equal(existsSync(dir), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a chosen temporary folder, other systems, and a missing /var/tmp are left alone", () => {
  const base = path.join(os.tmpdir(), "faden-temp-dir-missing");
  const chosen = { TMPDIR: "/somewhere" };
  assert.equal(diskTempDir({ platform: "linux", env: chosen, base }), null);
  assert.equal(diskTempDir({ platform: "darwin", env: {}, base }), null);
  assert.equal(diskTempDir({ platform: "linux", env: {}, base }), null);
});
