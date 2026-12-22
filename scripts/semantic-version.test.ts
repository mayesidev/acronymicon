import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { expect, it } from "vitest";

it("only tags a planned release when both the commit and version match", () => {
  const dir = mkdtempSync(join(tmpdir(), "semantic-version-"));
  const output = join(dir, "output");
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    CI: "true",
    GITHUB_OUTPUT: output,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
  function run(source: string, verifiedTag = "") {
    writeFileSync(output, "");
    return spawnSync(process.execPath, [resolve("scripts/semantic-version.mjs")], {
      cwd: dir,
      env: { ...env, SOURCE_SHA: source, VERIFIED_TAG: verifiedTag },
      encoding: "utf8",
    });
  }

  try {
    git("init", "-q", "-b", "main");
    git("init", "-q", "--bare", "-b", "main", "remote.git");
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "Release Test");
    git("remote", "add", "origin", `file://${dir}/remote.git`);
    // Exercise semantic-release against a local remote without the GitHub plugin.
    writeFileSync(join(dir, ".releaserc.json"), JSON.stringify({
      branches: ["main"],
      plugins: [resolve("node_modules/@semantic-release/commit-analyzer")],
    }));
    git("add", ".releaserc.json");
    git("commit", "-qm", "feat: initial version");
    git("push", "-q", "origin", "main");
    const sha = git("rev-parse", "HEAD");
    const plan = run(sha);
    expect(plan.status, plan.stderr).toBe(0);
    expect(readFileSync(output, "utf8")).toBe("release_tag=v1.0.0\n");
    expect(git("tag")).toBe("");

    for (const rejected of [run(sha, "v1.0.1"), run("0".repeat(40), "v1.0.0")]) {
      expect(rejected.status).not.toBe(0);
      expect(rejected.stderr).toContain("no longer matches");
    }
    expect(git("tag")).toBe("");

    const release = run(sha, "v1.0.0");
    expect(release.status, release.stderr).toBe(0);
    expect(git("rev-parse", "refs/tags/v1.0.0")).toBe(sha);
    git("commit", "--allow-empty", "-qm", "docs: update instructions");
    git("push", "-q", "origin", "main");
    const noRelease = run(git("rev-parse", "HEAD"));
    expect(noRelease.status, noRelease.stderr).toBe(0);
    expect(readFileSync(output, "utf8")).toBe("");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
