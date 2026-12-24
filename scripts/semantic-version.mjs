import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import semanticRelease from "semantic-release";

const { GITHUB_OUTPUT, SOURCE_SHA, VERIFIED_TAG } = process.env;
if (!GITHUB_OUTPUT || !/^[a-f0-9]{40}$/.test(SOURCE_SHA ?? "")) {
  throw new Error("A verified source commit and workflow output are required.");
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

// A local tag can survive a failed push. Only resume a published tag, and
// never promote an older version over a newer release on a delayed retry.
function retryTag() {
  const tags = new Map();
  const refs = git("ls-remote", "--tags", "--sort=-version:refname", "origin", "refs/tags/v*");
  for (const line of refs.split("\n")) {
    const match = /^([a-f0-9]{40})\s+refs\/tags\/(v\d+\.\d+\.\d+)(\^\{\})?$/.exec(line);
    if (!match) continue;
    const [, sha, tag, peeled] = match;
    if (peeled || !tags.has(tag)) tags.set(tag, sha);
  }
  const matches = [...tags.keys()].filter((tag) => tags.get(tag) === SOURCE_SHA);
  if (!matches.length) return;
  if (matches.length !== 1 || matches[0] !== tags.keys().next().value) {
    throw new Error("Cannot resume an ambiguous or superseded release.");
  }
  return matches[0];
}

// A failed success hook can leave a complete release. Never recreate it or
// replay comments. Only a confirmed 404 permits creating a missing release.
async function ensureGitHubRelease(tag) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
  if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_TOKEN) {
    throw new Error("GitHub release recovery requires the workflow credentials.");
  }
  const url = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/releases`;
  const headers = { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: "application/vnd.github+json" };
  let response = await fetch(`${url}/tags/${tag}`, { headers });
  if (response.status === 404) {
    response = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        tag_name: tag,
        target_commitish: SOURCE_SHA,
        name: tag,
        generate_release_notes: true,
      }),
    });
  }
  if (!response.ok) throw new Error(`GitHub release recovery failed (HTTP ${response.status}).`);
  const release = await response.json();
  if (release.tag_name !== tag || release.draft || release.prerelease) {
    throw new Error("Expected a published, stable GitHub release for the verified tag.");
  }
}

if (git("rev-parse", "HEAD") !== SOURCE_SHA) {
  throw new Error("The checkout no longer matches the verified candidate.");
}
const result = await semanticRelease({
  dryRun: !VERIFIED_TAG,
  // This hook runs before semantic-release writes the tag or publishes notes.
  verifyRelease: (_, { nextRelease }) => {
    if (
      nextRelease.gitHead !== SOURCE_SHA ||
      (VERIFIED_TAG && nextRelease.gitTag !== VERIFIED_TAG)
    ) {
      throw new Error("The release no longer matches the verified candidate.");
    }
  },
});

let tag = result?.nextRelease?.gitTag;
if (!tag && (VERIFIED_TAG || Number(process.env.GITHUB_RUN_ATTEMPT) > 1)) {
  tag = retryTag();
  if (VERIFIED_TAG && tag === VERIFIED_TAG) await ensureGitHubRelease(tag);
}
if (VERIFIED_TAG && tag !== VERIFIED_TAG) {
  throw new Error("The verified release was not created.");
}
if (tag) {
  appendFileSync(GITHUB_OUTPUT, `release_tag=${tag}\n`);
}
