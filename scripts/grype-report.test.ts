import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

function finding(ruleId: string, uri: string, image: string) {
  return {
    ruleId,
    locations: [{ physicalLocation: { artifactLocation: { uri } } }],
    message: { text: image },
    partialFingerprints: { primaryLocationLineHash: image, other: "keep" },
  };
}

function normalize(results: ReturnType<typeof finding>[]) {
  const directory = mkdtempSync(join(tmpdir(), "grype-"));
  try {
    const input = join(directory, "raw.sarif");
    const output = join(directory, "github.sarif");
    const original = { runs: [{ tool: { driver: { name: "Grype" } }, results }] };
    writeFileSync(input, JSON.stringify(original));
    const result = spawnSync(process.execPath, [
      ".github/actions/report-grype/normalize.mjs", input, output,
    ], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr);
    expect(readFileSync(input, "utf8")).toBe(JSON.stringify(original));
    return (JSON.parse(readFileSync(output, "utf8")) as typeof original).runs[0].results;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it("groups identical findings across builds while preserving evidence and distinct locations", () => {
  const raw = [
    finding("CVE-1-libc6", "/libc6", "ci-arm64"),
    finding("CVE-1-libc6", "/libc6", "published-amd64"),
    finding("CVE-1-other", "/libc6", "ci-arm64"),
    finding("CVE-2-libc6", "/libc6", "ci-arm64"),
    finding("CVE-1-libc6", "/copy/libc6", "ci-arm64"),
  ];
  const results = normalize(raw);
  const hashes = results.map((r) => r.partialFingerprints.primaryLocationLineHash);
  expect(hashes[0]).toBe(hashes[1]);
  expect(new Set(hashes).size).toBe(4);
  expect(results.map((r) => r.message)).toEqual(raw.map((r) => r.message));
  expect(results.every((r) => r.partialFingerprints.other === "keep")).toBe(true);
});

it("accepts a clean scan and rejects incomplete identities", () => {
  expect(normalize([])).toEqual([]);
  expect(() => normalize([finding("CVE-1-libc6", "", "ci")])).toThrow(/location/);
});
