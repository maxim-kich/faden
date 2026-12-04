import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fromEnv, macConfigFile } from "../scripts/old-names.mjs";

test("a variable's new name wins, and its old name still works with a notice", () => {
  const said = [];
  const log = (line) => said.push(line);
  const env = { FADEN_TEST_PORT: "1", MARGIN_TEST_PORT: "2" };
  assert.equal(fromEnv("TEST_PORT", env, log), "1");
  assert.deepEqual(said, []);
  delete env.FADEN_TEST_PORT;
  assert.equal(fromEnv("TEST_PORT", env, log), "2");
  assert.equal(fromEnv("TEST_PORT", env, log), "2");
  assert.equal(said.length, 1, "says it once");
  assert.match(said[0], /MARGIN_TEST_PORT is now called FADEN_TEST_PORT/);
  assert.equal(fromEnv("MAC_HOST", {}, log), undefined);
});

test("an empty new variable counts as not set", () => {
  const log = () => {};
  assert.equal(
    fromEnv(
      "CHECK_TESTS",
      { FADEN_CHECK_TESTS: "", MARGIN_CHECK_TESTS: "f" },
      log,
    ),
    "f",
  );
  assert.equal(fromEnv("CHECK_TESTS", { FADEN_CHECK_TESTS: "" }, log), "");
});

test("the processes a check starts don't repeat a notice", () => {
  const said = [];
  const log = (line) => said.push(line);
  const env = { MARGIN_TEST_PORT: "2", MARGIN_MAC: "off" };
  fromEnv("TEST_PORT", env, log);
  // A chunk of browser tests, started with the check's environment.
  const child = { ...env };
  assert.equal(fromEnv("TEST_PORT", child, log), "2");
  assert.equal(said.length, 1);
  assert.equal(fromEnv("MAC", child, log), "off");
  assert.equal(said.length, 2, "another name still says its own");
});

test("the Mac's config file: the new place, else the old one with a notice", () => {
  const home = path.join(path.sep, "home", "someone");
  const fresh = path.join(home, ".config", "faden", "mac.json");
  const old = path.join(home, ".config", "margin", "mac.json");
  const said = [];
  const log = (line) => said.push(line);
  const env = {};
  const only =
    (...files) =>
    (file) =>
      files.includes(file);
  assert.equal(macConfigFile(home, log, only(), env), fresh);
  assert.equal(macConfigFile(home, log, only(fresh, old), env), fresh);
  assert.deepEqual(said, []);
  assert.equal(macConfigFile(home, log, only(old), env), old);
  assert.equal(macConfigFile(home, log, only(old), env), old);
  assert.equal(said.length, 1);
  assert.match(said[0], /Move .*margin.*mac\.json to .*faden.*mac\.json/);
});
