import { readFileSync } from "node:fs";

const changedFiles = readFileSync(0, "utf8").split(/\r?\n/).filter(Boolean);
const scope = {
  application: false,
  browser: false,
  container: false,
  renovate_config: false,
};

for (const file of changedFiles) {
  if (file === "renovate.json") {
    scope.renovate_config = true;
    continue;
  }

  if (isDocumentation(file)) {
    continue;
  }

  if (
    file === ".github/workflows/build-container.yml" ||
    file === ".github/workflows/publish-container.yml"
  ) {
    scope.application = true;
    scope.container = true;
    continue;
  }

  if (isContainerOnly(file)) {
    scope.container = true;
    continue;
  }

  scope.application = true;
  scope.browser = true;
  scope.container = true;
}

for (const [name, enabled] of Object.entries(scope)) {
  process.stdout.write(`${name}=${enabled}\n`);
}

function isDocumentation(file) {
  return file === "LICENSE" || file.startsWith("docs/") || file.endsWith(".md");
}

function isContainerOnly(file) {
  return file === ".dockerignore" || file === "Dockerfile";
}
