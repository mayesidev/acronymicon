import { appendFileSync } from "node:fs";
import semanticRelease from "semantic-release";

const { GITHUB_OUTPUT, SOURCE_SHA, VERIFIED_TAG } = process.env;
if (!GITHUB_OUTPUT || !/^[a-f0-9]{40}$/.test(SOURCE_SHA ?? "")) {
  throw new Error("A verified source commit and workflow output are required.");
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

const tag = result?.nextRelease?.gitTag;
if (VERIFIED_TAG && tag !== VERIFIED_TAG) {
  throw new Error("The verified release was not created.");
}
if (tag) {
  appendFileSync(GITHUB_OUTPUT, `release_tag=${tag}\n`);
}
