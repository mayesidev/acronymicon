import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { expect, it, onTestFinished } from "vitest";

const versionScript = resolve("scripts/semantic-version.mjs");

function repository(failPublish = false) {
  const dir = mkdtempSync(join(tmpdir(), "semantic-version-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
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

  git("init", "-q", "-b", "main");
  git("init", "-q", "--bare", "-b", "main", "remote.git");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Release Test");
  git("remote", "add", "origin", `file://${dir}/remote.git`);
  const plugins = [resolve("node_modules/@semantic-release/commit-analyzer")];
  if (failPublish) {
    writeFileSync(join(dir, "fail.mjs"),
      'export function publish() { throw new Error("failed after pushing the tag"); }');
    plugins.push("./fail.mjs");
  }
  writeFileSync(join(dir, ".releaserc.json"), JSON.stringify({ branches: ["main"], plugins }));
  git("add", ".releaserc.json");
  git("commit", "-qm", "feat: initial version");
  git("push", "-q", "origin", "main");
  const sha = git("rev-parse", "HEAD");

  async function run(source: string, verifiedTag = "", extraEnv: Record<string, string> = {}) {
    writeFileSync(output, "");
    await promisify(execFile)(process.execPath, [versionScript], {
      cwd: dir,
      env: { ...env, SOURCE_SHA: source, VERIFIED_TAG: verifiedTag, ...extraEnv },
    });
    return readFileSync(output, "utf8");
  }
  return { git, run, sha };
}

it("only tags a planned release when both the commit and version match", async () => {
  const { git, run, sha } = repository();
  await expect(run(sha)).resolves.toBe("release_tag=v1.0.0\n");
  expect(git("tag")).toBe("");

  await expect(run(sha, "v1.0.1")).rejects.toThrow("no longer matches");
  await expect(run("0".repeat(40), "v1.0.0")).rejects.toThrow("no longer matches");
  expect(git("tag")).toBe("");

  await run(sha, "v1.0.0");
  expect(git("rev-parse", "refs/tags/v1.0.0")).toBe(sha);
  git("commit", "--allow-empty", "-qm", "docs: update instructions");
  git("push", "-q", "origin", "main");
  const docs = git("rev-parse", "HEAD");
  await expect(run(docs)).resolves.toBe("");
  await expect(run(docs, "", { GITHUB_RUN_ATTEMPT: "2" })).resolves.toBe("");
  await expect(run(docs, "v1.0.0")).rejects.toThrow("verified release was not created");
}, 30_000);

it("recovers failed jobs and full reruns after semantic-release pushes the tag", async () => {
  const { git, run, sha } = repository(true);
  const tag = "v1.0.0";
  await expect(run(sha, tag)).rejects.toThrow("failed after pushing the tag");
  expect(git("ls-remote", "--tags", "origin")).toBe(`${sha}\trefs/tags/${tag}`);

  let status = 503;
  let draft = false;
  const calls: string[] = [];
  const bodies: string[] = [];
  const server = createServer((request, response) => {
    calls.push(`${request.method} ${request.url}`);
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => { body += chunk; });
    request.on("end", () => {
      if (request.method === "POST") {
        bodies.push(body);
        status = 200;
      }
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ tag_name: tag, draft, prerelease: false }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => { server.close(); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test server port.");
  const retry = {
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_API_URL: `http://127.0.0.1:${address.port}`,
    GITHUB_REPOSITORY: "test/app",
    GITHUB_TOKEN: "test-token",
  };
  const expected = `release_tag=${tag}\n`;
  await expect(run(sha, "", retry)).resolves.toBe(expected);
  await expect(run(sha, "v1.0.1", retry)).rejects.toThrow("verified release was not created");
  expect(calls).toEqual([]);

  await expect(run(sha, tag, retry)).rejects.toThrow("HTTP 503");
  status = 404;
  await expect(run(sha, tag, retry)).resolves.toBe(expected);
  // An existing release (for example after a failed success hook) is reused.
  await expect(run(sha, tag, retry)).resolves.toBe(expected);
  const lookup = "GET /repos/test/app/releases/tags/v1.0.0";
  expect(calls).toEqual([lookup, lookup, "POST /repos/test/app/releases", lookup]);
  expect(bodies.map((body) => JSON.parse(body) as unknown)).toEqual([{
    tag_name: tag, target_commitish: sha, name: tag, generate_release_notes: true,
  }]);

  draft = true;
  await expect(run(sha, tag, retry)).rejects.toThrow("published, stable GitHub release");
  git("tag", "v1.0.1", sha);
  git("push", "-q", "origin", "v1.0.1");
  await expect(run(sha, "", retry)).rejects.toThrow("ambiguous or superseded");
  expect(bodies).toHaveLength(1);
}, 30_000);
