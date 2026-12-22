import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const ciWorkflow = readFileSync(".github/workflows/ci.yml", "utf8");
const buildWorkflow = readFileSync(".github/workflows/build-container.yml", "utf8");
const semanticWorkflow = readFileSync(".github/workflows/semantic-release.yml", "utf8");
const manualWorkflow = readFileSync(".github/workflows/release.yml", "utf8");
const publishWorkflow = readFileSync(
  ".github/workflows/publish-container.yml",
  "utf8",
);
const qualityJob = ciWorkflow
  .split("\n  quality:\n", 2)[1]
  ?.split("\n  browser:\n", 1)[0];
const armJob = ciWorkflow
  .split("\n  multi-architecture:\n", 2)[1]
  ?.split("\n  commit:\n", 1)[0];
const prepareJob = buildWorkflow
  .split("\n  prepare:\n", 2)[1]
  ?.split("\n  build:\n", 1)[0];
const buildJob = buildWorkflow.split("\n  build:\n", 2)[1];
const publishJob = publishWorkflow.split("\n  publish:\n", 2)[1];

if (!qualityJob) {
  throw new Error("CI must define a quality job before the browser job.");
}

if (!prepareJob || !buildJob || !publishJob) {
  throw new Error("Container publishing must validate, build, and assemble.");
}

describe("CI container-build policy", () => {
  it("uses the same changed-file scope for both container architectures", () => {
    const containerCondition = "if: needs.scope.outputs.container == 'true'";
    expect(qualityJob).toContain(`- name: Build container\n        ${containerCondition}`);
    expect(armJob).toContain(`needs: scope\n    ${containerCondition}`);
  });

  it("bounds both the quality job and GitHub Actions cache operations", () => {
    expect(qualityJob).toContain("timeout-minutes: 15");
    expect(qualityJob).toContain(
      "cache-from: type=gha,scope=ci,timeout=3m",
    );
    expect(qualityJob).toContain(
      "cache-to: type=gha,mode=min,scope=ci,timeout=2m,ignore-error=true",
    );
  });

  it.each([
    "- name: Smoke test container",
    "- name: Scan final runtime image",
    "- name: Publish Grype findings to GitHub Security",
  ])("retains the post-build check %s", (step) => {
    expect(qualityJob.indexOf(step)).toBeGreaterThan(
      qualityJob.indexOf("- name: Build container"),
    );
  });
});

describe("Grype GitHub reporting", () => {
  const dailyWorkflow = readFileSync(
    ".github/workflows/container-security.yml",
    "utf8",
  );
  it.each([
    [qualityJob, "grype-runtime-amd64", "container-vulnerability-report.sarif"],
    [armJob, "grype-runtime-arm64", "container-vulnerability-report-arm64.sarif"],
    [
      dailyWorkflow,
      "grype-published-${{ matrix.architecture }}",
      "container-vulnerability-report.sarif",
    ],
    [
      buildJob,
      "grype-published-${{ matrix.artifact }}",
      "container-vulnerability-report.sarif",
    ],
  ])("uploads reports without a severity or expiry gate", (job, category, report) => {
    expect(job).toContain("security-events: write");
    expect(job).toContain("fail-build: false");
    expect(job).toContain("only-fixed: false");
    expect(job).toContain("output-format: sarif");
    expect(job).toContain("uses: ./.github/actions/report-grype");
    expect(job).toContain(`report: ${report}`);
    expect(job).toContain(`category: ${category}`);
    expect(job).toContain("if-no-files-found: error");
    expect(job).not.toContain("continue-on-error");
    expect(job).not.toContain("check-container-scan");
    expect(job).not.toContain("container-scan-exceptions");
  });

  it("only uploads the normalized copy to code scanning", () => {
    const action = readFileSync(".github/actions/report-grype/action.yml", "utf8");
    expect(action).toContain('normalize.mjs" "$REPORT" "$RUNNER_TEMP/github-grype.sarif"');
    expect(action).toContain("sarif_file: ${{ runner.temp }}/github-grype.sarif");
    expect(action).toContain("category: ${{ inputs.category }}");
    expect(action).toContain("wait-for-processing: true");
  });

  it("preserves signature verification alongside container reporting", () => {
    expect(
      qualityJob.indexOf("- name: Verify dependency signatures"),
    ).toBeGreaterThan(
      qualityJob.indexOf("- name: Publish Grype findings to GitHub Security"),
    );
    expect(qualityJob).toContain("run: pnpm run security:audit:signatures");
  });

  it("rescans both published architectures daily using an immutable image", () => {
    expect(dailyWorkflow).toContain('cron: "17 8 * * *"');
    expect(dailyWorkflow).toContain("workflow_dispatch:");
    expect(dailyWorkflow).toContain("architecture: amd64");
    expect(dailyWorkflow).toContain("architecture: arm64");
    expect(dailyWorkflow).toContain('docker pull --platform "linux/$ARCHITECTURE"');
    expect(dailyWorkflow).toContain("@sha256:[0-9a-f]{64}");
    expect(dailyWorkflow).toContain("image: ${{ steps.image.outputs.image }}");
    expect(dailyWorkflow).toContain("container-image.json");
  });
});

describe("release ordering", () => {
  it("only builds throwaway images for PRs", () => {
    expect(ciWorkflow).toContain(
      "container: ${{ github.event_name == 'pull_request' && steps.scope.outputs.container == 'true' }}",
    );
  });

  it("gates automatic releases on the planned version and verified images", () => {
    expect(semanticWorkflow).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(semanticWorkflow).toContain("if: needs.plan.outputs.release_tag != ''");
    expect(semanticWorkflow.match(/source_sha: \$\{\{ github.event.workflow_run.head_sha \}\}/g)).toHaveLength(3);
    expect(semanticWorkflow).toContain("release:\n    needs: [plan, build]");
    expect(semanticWorkflow).toContain("verified_tag: ${{ needs.plan.outputs.release_tag }}");
    expect(semanticWorkflow).toContain("publish:\n    needs: [build, release]");
  });

  it("verifies the requested tag and passes its exact commit to manual builds", () => {
    expect(ciWorkflow).toContain("format('refs/tags/{0}', inputs.release_tag)");
    expect(ciWorkflow.match(/ref: \$\{\{ needs.scope.outputs.source_sha \}\}/g)).toHaveLength(2);
    expect(manualWorkflow).toContain("source_sha: ${{ needs.verify.outputs.source_sha }}");
    expect(manualWorkflow).toContain("publish:\n    needs: build");
  });

  it.each([semanticWorkflow, manualWorkflow])("promotes the verified version without rebuilding", (workflow) => {
    const build = workflow.split("\n  build:\n")[1]?.split("\n  publish:\n")[0];
    expect(build).toContain("uses: ./.github/workflows/build-container.yml");
    expect(build).toContain("security-events: write");
    expect(workflow).toContain("uses: ./.github/workflows/publish-container.yml");
    expect(workflow).toContain("version: ${{ needs.build.outputs.version }}");
    expect(publishWorkflow).not.toContain("docker/build-push-action");
  });
});

describe("release container-publish policy", () => {
  it("checks out the tested source and validates release inputs", () => {
    expect(prepareJob).toContain("^v[0-9]+\\.[0-9]+\\.[0-9]+$");
    expect(buildJob).toContain("needs: prepare");
    expect(prepareJob).toContain("^[0-9a-f]{40}$");
    expect(buildJob).toContain("ref: ${{ inputs.source_sha }}");
    expect(buildJob).toContain("context: ./source");
  });

  it("builds AMD64 and ARM64 natively without QEMU", () => {
    expect(buildJob).toContain("platform: linux/amd64\n            runner: ubuntu-26.04");
    expect(buildJob).toContain("platform: linux/arm64\n            runner: ubuntu-26.04-arm");
    expect(buildJob).toContain("platforms: ${{ matrix.platform }}");
    expect(buildWorkflow).not.toContain("docker/setup-qemu-action");
  });

  it("preserves per-platform provenance and SBOM in digest-based publication", () => {
    expect(buildJob).toContain("push-by-digest=true,name-canonical=true,push=true");
    expect(buildJob).toContain("provenance: mode=max");
    expect(buildJob).toContain("sbom: true");
    expect(buildJob).toContain("IMAGE_DIGEST: ${{ steps.image.outputs.digest }}");
    expect(publishWorkflow).not.toContain("actions: write");
    expect(publishWorkflow).not.toContain("attestations: write");
    expect(publishWorkflow).not.toContain("id-token: write");
  });

  it("builds the release tag into the published application metadata", () => {
    expect(buildJob).toContain(
      "ACRONYMICON_VERSION=${{ inputs.release_tag }}",
    );
  });

  it("scans the exact built digest once before making it available for tagging", () => {
    const resolve = buildJob.indexOf("- name: Resolve release image for scanning");
    const scan = buildJob.indexOf("- name: Scan release runtime image");
    const report = buildJob.indexOf("- name: Upload release vulnerability report");
    const publishReport = buildJob.indexOf(
      "- name: Publish release Grype findings to GitHub Security",
    );
    const save = buildJob.indexOf("- name: Save image digest");
    const upload = buildJob.indexOf("- name: Upload image digest");

    expect(resolve).toBeGreaterThan(
      buildJob.indexOf("- name: Build and push image by digest"),
    );
    const smoke = buildJob.indexOf("- name: Smoke test release digest");
    expect(smoke).toBeGreaterThan(resolve);
    expect(scan).toBeGreaterThan(smoke);
    expect(buildJob).toContain("CONTAINER_IMAGE: ${{ steps.release-image.outputs.image }}");
    expect(buildJob).toContain("EXPECTED_ACRONYMICON_VERSION: ${{ inputs.release_tag }}");
    expect(buildJob).toContain("node source/scripts/smoke-container.mjs");
    expect(report).toBeGreaterThan(scan);
    expect(publishReport).toBeGreaterThan(report);
    expect(save).toBeGreaterThan(publishReport);
    expect(upload).toBeGreaterThan(save);
    expect(buildJob).toContain('image="$REGISTRY_IMAGE@$IMAGE_DIGEST"');
    expect(buildJob).toContain('docker pull --platform "$PLATFORM" "$image"');
    expect(buildJob).toContain("image: ${{ steps.release-image.outputs.image }}");
    expect(buildJob).toContain("container-image.json");
    expect(buildJob.match(/uses: anchore\/scan-action@/g)).toHaveLength(1);
    expect(publishJob).not.toContain("anchore/scan-action@");
  });

  it("keeps scan or report failures from exposing release digests or tags", () => {
    const digestSteps = buildJob.slice(buildJob.indexOf("- name: Save image digest"));
    expect(digestSteps).not.toContain("if:");
    expect(buildJob).not.toContain("continue-on-error");
    expect(publishJob).not.toContain("if:");
  });

  it("applies existing tags only after both platforms build and verifies the manifest", () => {
    expect(publishJob).toContain("type=raw,value=${{ inputs.version }}");
    expect(publishJob).toContain("type=raw,value=${{ inputs.major_minor }}");
    expect(publishJob).toContain("type=raw,value=latest");
    expect(publishJob).toContain("pattern: release-digest-*");
    expect(publishJob).toContain('"${#digests[@]}" -eq 2');
    expect(publishJob).toContain('docker buildx imagetools create "${args[@]}"');
    expect(publishJob).toContain('sort == ["amd64", "arm64"]');
    expect(publishJob).toContain("--format '{{json .Provenance}}'");
    expect(publishJob).toContain("--format '{{json .SBOM}}'");
  });
});

describe("CI build metadata policy", () => {
  it("exercises a known version in container builds and smoke tests", () => {
    expect(
      ciWorkflow.match(
        /ACRONYMICON_VERSION=\$\{\{ env\.ACRONYMICON_TEST_VERSION \}\}/g,
      ),
    ).toHaveLength(2);
    expect(
      ciWorkflow.match(
        /EXPECTED_ACRONYMICON_VERSION: \$\{\{ env\.ACRONYMICON_TEST_VERSION \}\}/g,
      ),
    ).toHaveLength(2);
  });
});

describe("Renovate configuration validation", () => {
  it("runs the validator in the required quality job when Renovate config changes", () => {
    expect(ciWorkflow).toContain(
      "renovate_config: ${{ steps.scope.outputs.renovate_config }}",
    );
    expect(qualityJob).toContain(
      "if: needs.scope.outputs.renovate_config == 'true'",
    );
    expect(qualityJob).toContain(
      "pnpm --package=renovate@44.39.0 dlx renovate-config-validator",
    );
  });
});

describe("GitHub dependency security", () => {
  const workflow = readFileSync(
    ".github/workflows/dependency-security.yml",
    "utf8",
  );
  const review = workflow
    .split("\n  review:\n", 2)[1]
    ?.split("\n  inventory:\n", 1)[0];
  const inventory = workflow.split("\n  inventory:\n", 2)[1];

  it("blocks newly introduced vulnerabilities across dependency scopes", () => {
    expect(review).toContain("if: github.event_name == 'pull_request'");
    expect(review).toContain("actions/dependency-review-action@");
    expect(review).toContain("fail-on-severity: low");
    expect(review).toContain("fail-on-scopes: runtime, development, unknown");
    expect(review).not.toContain("allow-ghsas");
    expect(review).not.toContain("warn-only");
    expect(review).not.toContain("continue-on-error");
    expect(ciWorkflow).not.toContain("run: pnpm run security:check");
    expect(ciWorkflow).toContain("run: pnpm run security:audit:signatures");
  });

  it("refreshes the trusted default-branch inventory without PR write access", () => {
    expect(workflow).toContain('cron: "43 8 * * *"');
    expect(inventory).toContain("if: github.event_name != 'pull_request'");
    expect(inventory).toContain("ref: main");
    expect(inventory).toContain("contents: write");
    expect(inventory).toContain("snapshot-ref: refs/heads/main");
    expect(inventory).toContain("snapshot-sha: ${{ steps.source.outputs.sha }}");
    expect(inventory).toContain("fail-on-empty: true");
    expect(inventory).not.toContain("pnpm install");
    expect(review).not.toContain("contents: write");
    expect(workflow).not.toContain("pull_request_target");
  });
});
