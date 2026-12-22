import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [, , input, output] = process.argv;
const report = JSON.parse(readFileSync(input, "utf8"));

for (const run of report.runs) {
  if (run.tool.driver.name.toLowerCase() !== "grype") {
    throw new Error("Expected a Grype SARIF report.");
  }
  for (const result of run.results) {
    // Grype's rule ID includes the vulnerability and package. Keep separate
    // installations distinct without depending on architecture or image ID.
    const uri = result.locations?.[0]?.physicalLocation?.artifactLocation?.uri;
    if (!result.ruleId || !uri) {
      throw new Error("Missing Grype rule ID or package location.");
    }
    const hash = createHash("sha256")
      .update(JSON.stringify([result.ruleId, uri]))
      .digest("hex");
    result.partialFingerprints = {
      ...result.partialFingerprints,
      primaryLocationLineHash: `${hash}:1`,
    };
  }
}

writeFileSync(output, JSON.stringify(report));
