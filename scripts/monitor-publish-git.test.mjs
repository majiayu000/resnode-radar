import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("the publication step pushes new and changed snapshots only", {
  skip: process.platform === "win32" || ["git", "bash"].some((bin) => spawnSync(bin, ["--version"]).status !== 0)
}, (t) => {
  const root = mkdtempSync(join(tmpdir(), "resnode-publish-git-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "gitconfig") };
  const cwd = join(root, "work");
  const remote = join(root, "remote.git");
  mkdirSync(cwd);
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "--bare", "--initial-branch=main", remote);
  git("init", "--initial-branch=main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("commit", "--allow-empty", "-m", "seed");
  git("remote", "add", "origin", remote);
  git("push", "-u", "origin", "main");
  mkdirSync(join(cwd, "data"));
  const yaml = readFileSync(new URL("../.github/workflows/monitor.yml", import.meta.url), "utf8");
  const block = yaml.match(/- name: Commit monitor data\n        run: \|\n((?:          [^\n]*\n?)+)/);
  assert.ok(block, "expected the publish step");
  const publish = () => execFileSync("bash", ["-e", "-c", block[1].replace(/^          /gm, "")],
    { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const path = "data/products.json";
  const remoteGit = (...args) => git("--git-dir", remote, ...args);
  for (const [value, count] of [["{}", "2"], ["{}", "2"], ['{"new":true}', "3"]]) {
    writeFileSync(join(cwd, path), value);
    publish();
    assert.equal(remoteGit("rev-list", "--count", "main"), count);
    assert.equal(remoteGit("show", "main:" + path), value);
  }
});
