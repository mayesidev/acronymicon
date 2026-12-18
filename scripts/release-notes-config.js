import conventionalCommits from "conventional-changelog-conventionalcommits";

const types = [
  { type: "feat", section: "Features" },
  { type: "feature", section: "Features" },
  { type: "fix", section: "Bug Fixes" },
  { type: "perf", section: "Performance Improvements" },
  { type: "revert", section: "Reverts" },
  {
    type: "refactor",
    scope: "no-release",
    section: "Code Refactoring",
    effect: "hidden",
  },
  { type: "refactor", section: "Code Refactoring" },
  { type: "build", scope: "runtime", section: "Build System" },
  { type: "build", section: "Build System", effect: "hidden" },
  { type: "chore", scope: "deps", section: "Dependencies" },
  { type: "chore", scope: "deps-runtime", section: "Dependencies" },
  { type: "chore", section: "Miscellaneous Chores", effect: "hidden" },
  { type: "docs", section: "Documentation", effect: "hidden" },
  { type: "style", section: "Styles", effect: "hidden" },
  { type: "test", section: "Tests", effect: "hidden" },
  { type: "ci", section: "Continuous Integration", effect: "hidden" },
];

export default function releaseNotesConfig() {
  return conventionalCommits({ types });
}
