import { lstatSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const CANONICAL_NODE_ENGINE = ">=22.22.1 <23";
const CANONICAL_BUN_ENGINE = ">=1.3 <2";

export function supportsCanonicalNodeVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version);
  if (match === null) return false;
  const [, majorText, minorText, patchText] = match;
  const major = Number(majorText);
  const minor = Number(minorText);
  const patch = Number(patchText);
  return major === 22 && (minor > 22 || (minor === 22 && patch >= 1));
}
const REQUIRED_ROOT_RELEASE_SCRIPTS = Object.freeze({
  "check:dependencies":
    "node --test scripts/check/check-first-party-dependencies.test.mjs && node scripts/check/check-first-party-dependencies.mjs",
  "check:retained-host-removal": "node scripts/check/check-retained-host-removal.mjs",
  build: "node scripts/build/build-packages.mjs",
  "build:typescript": "node scripts/build/build-typescript-packages.mjs",
  typecheck:
    "tsc -p tsconfig.json --noEmit && tsc -p packages/sytui-react/tsconfig.json --noEmit && tsc -p examples/tsconfig.json --noEmit",
  test: "npm run test:release && node --test scripts/spec/dense-community-fixture.test.mjs && npm run test --workspace=@sytui/spec --workspace=@sytui/core --workspace=@sytui/controllers --workspace=@sytui/host-node --workspace=@sytui/jsx --workspace=@sytui/ui --workspace=@sytui/react --workspace=@sytui/testing --workspace=sytui --workspace=examples/sytui-showcase --workspace=examples/sytui-agent-console --if-present",
  "test:prepared": "node scripts/check/run-prepared-package-tests.mjs --root",
  "catalogue:check":
    "node scripts/legacy/export-component-catalogue.mjs --check && node scripts/legacy/generate-component-catalogue.mjs --check && node scripts/legacy/check-react-catalogue.mjs && npm run catalogue:test",
  "native:authoring-data:check": "node scripts/spec/generate-native-authoring-data.mjs --check",
  "tailwind:property-order:check":
    "node scripts/legacy/generate-tailwind-property-order.mjs --check",
  "tailwind:property-order:validate": "node scripts/legacy/tailwind-property-order-validate.mjs",
  "test:release":
    "node --test scripts/check/check-graph.test.mjs scripts/check/check-parallel.test.mjs scripts/check/check-scheduler.test.mjs scripts/bench/run.test.mjs scripts/bench/completion.test.mjs scripts/bench/check-budgets.test.mjs scripts/bench/pty-latency/stats.test.mjs scripts/ci/ci-tier.test.mjs scripts/ci/ci-stage-receipt.test.mjs scripts/release/release-check.test.mjs scripts/release/release-contract.test.mjs scripts/legacy/tailwind-compat.test.mjs scripts/legacy/tailwind-compatibility-contract.test.mjs scripts/legacy/tailwind-property-order.test.mjs scripts/legacy/validate-tailwind-terminal-mapping.test.mjs scripts/release/release-native-aggregate.test.mjs scripts/ci/release-ci-environment.test.mjs scripts/release/release-toolchain.test.mjs scripts/legacy/check-removal.test.mjs scripts/check/prepared-output.test.mjs scripts/release/packaged-closure.test.mjs scripts/build/clean.test.mjs scripts/release/local-package-bundle.test.mjs scripts/build/checkout-bootstrap.test.mjs scripts/check/check-rust.test.mjs scripts/check/lint-tests.test.mjs scripts/spec/spec-hashes.test.mjs",
  lint: "oxlint --type-aware --deny-warnings .",
  "lint:tests": "node scripts/check/lint-tests.mjs",
  "format:check": "oxfmt --check .",
  pack: "npm run pack:check --workspace=@sytui/spec --workspace=@sytui/core --workspace=@sytui/controllers --workspace=@sytui/host-node --workspace=@sytui/jsx --workspace=@sytui/ui --workspace=@sytui/react --workspace=@sytui/testing --workspace=sytui --workspace=examples/sytui-showcase --workspace=examples/sytui-agent-console --if-present",
  "check:rust": "node scripts/check/check-rust.mjs",
  "check:removal": "node scripts/legacy/check-removal.mjs",
  check: "node scripts/check/check-parallel.mjs",
  "check:serial":
    "npm run check:dependencies && npm run check:retained-host-removal && npm run catalogue:check && npm run protocol:check --workspace=@sytui/spec && npm run native:authoring-data:check && npm run build && npm run typecheck && npm run lint && npm run lint:tests && npm run format:check && npm run tailwind:property-order:check && npm run tailwind:property-order:validate && npm run spec:hashes && npm run test:prepared && npm run check:removal && npm run pack",
});
const REQUIRED_PACKAGE_RELEASE_SCRIPTS = Object.freeze({
  "@sytui/controllers": Object.freeze({
    build: "tsc -p tsconfig.build.json && node ../sytui/scripts/bundle-package.mjs",
    lint: "oxlint --type-aware --deny-warnings src test",
    "format:check": "oxfmt --config ../../.oxfmtrc.json --check src test",
    test: "SYTUI_VITEST_SUITE=all vitest run --config vitest.config.ts",
    "pack:check": "node ../sytui/scripts/pack-check.mjs",
  }),
  "@sytui/core": Object.freeze({
    build: "tsc -p tsconfig.build.json && node ../sytui/scripts/bundle-package.mjs",
    lint: "oxlint --type-aware --deny-warnings src test",
    "format:check": "oxfmt --config ../../.oxfmtrc.json --check src test",
    test: "node ../../scripts/check/run-prepared-package-tests.mjs && vitest run --config vitest.config.ts && node --test test/public-import.test.mjs test/retained-host-removal.test.mjs",
    "pack:check": "node ../sytui/scripts/pack-check.mjs",
  }),
  "@sytui/host-node": Object.freeze({
    build: "npm run build:typescript && npm run build:native",
    "build:typescript": "tsc -p tsconfig.build.json && node ../sytui/scripts/bundle-package.mjs",
    lint: "oxlint --type-aware --deny-warnings src test",
    "format:check": "oxfmt --config ../../.oxfmtrc.json --check src test",
    test: "vitest run --config vitest.config.ts && node --test test/native-import-cycle.test.mjs test/public-import.test.mjs",
    "pack:check": "node ../sytui/scripts/pack-check.mjs",
  }),
  "@sytui/jsx": Object.freeze({
    build: "tsc -p tsconfig.build.json && node ../sytui/scripts/bundle-package.mjs",
    lint: "oxlint --type-aware --deny-warnings src test",
    "format:check": "oxfmt --config ../../.oxfmtrc.json --check src test",
    test: "vitest run --config vitest.config.ts",
    "pack:check": "node ../sytui/scripts/pack-check.mjs",
  }),
  "@sytui/react": Object.freeze({
    build: "tsc -p tsconfig.build.json && node ../sytui/scripts/bundle-package.mjs",
    lint: "oxlint --type-aware --deny-warnings src test",
    "format:check": "oxfmt --config ../../.oxfmtrc.json --check src test",
    test: "node ../../scripts/check/run-prepared-package-tests.mjs && vitest run --config vitest.config.ts",
    "pack:check": "node ../sytui/scripts/pack-check.mjs",
  }),
  "@sytui/spec": Object.freeze({
    build: "tsc -p tsconfig.build.json && node ../sytui/scripts/bundle-package.mjs",
    lint: "oxlint --type-aware --deny-warnings src test scripts",
    "format:check": "oxfmt --config ../../.oxfmtrc.json --check src test scripts",
    test: "vitest run --config vitest.config.ts && node --test test/packed-import.test.mjs",
    "pack:check": "node ../sytui/scripts/pack-check.mjs",
  }),
  "@sytui/testing": Object.freeze({
    build: "tsc -p tsconfig.build.json && node ../sytui/scripts/bundle-package.mjs",
    lint: "oxlint --type-aware --deny-warnings src test scripts",
    "format:check": "oxfmt --config ../../.oxfmtrc.json --check src test scripts",
    test: "npm run test:all",
    "test:all": "SYTUI_TEST_PROFILE=all vitest run --config vitest.config.ts",
    "pack:check": "node ../sytui/scripts/pack-check.mjs",
  }),
  "@sytui/ui": Object.freeze({
    build: "tsc -p tsconfig.build.json && node ../sytui/scripts/bundle-package.mjs",
    lint: "oxlint --type-aware --deny-warnings src test",
    "format:check": "oxfmt --config ../../.oxfmtrc.json --check src test",
    test: "node ../../scripts/check/run-prepared-package-tests.mjs && vitest run --config vitest.config.ts && node --test test/public-import.test.mjs test/public-callable-types.test.mjs test/product-docs.test.mjs test/question-queue-public-import.test.mjs test/selective-entrypoints.test.mjs",
    "pack:check": "node ../sytui/scripts/pack-check.mjs",
  }),
  sytui: Object.freeze({
    build: "tsc -p tsconfig.build.json && node ../sytui/scripts/bundle-package.mjs",
    lint: "oxlint --type-aware --deny-warnings src test scripts",
    "format:check": "oxfmt --config ../../.oxfmtrc.json --check src test scripts",
    "metadata:check": "node --test test/package-metadata.test.mjs",
    test: "node ../../scripts/check/run-prepared-package-tests.mjs && vitest run --config vitest.config.ts && node --test scripts/native-provenance.test.mjs scripts/pack-check.test.mjs test/docs-contract.test.mjs test/public-contract-types.test.mjs test/public-import.test.mjs test/public-cell-frame-projection.test.mjs && node --test --test-concurrency=2 test/starter-import.test.mjs && npm run test:native-selection:pty && npm run test:terminal:pty && npm run test:lifecycle:pty",
    "test:lifecycle:pty":
      "node --test --test-concurrency=1 test/cursor-probe-pty.test.mjs test/run-exit-pty.test.mjs test/native-mouse-restore-pty.test.mjs test/stalled-output-pty.test.mjs",
    "pack:check": "npm run metadata:check && node scripts/pack-check.mjs",
  }),
});
const CANONICAL_RELEASE_PACKAGE_NAMES = Object.freeze(
  Object.keys(REQUIRED_PACKAGE_RELEASE_SCRIPTS),
);
const REQUIRED_EXAMPLE_RELEASE_SCRIPTS = Object.freeze({
  "@example/sytui-agent-console": Object.freeze({
    build: "tsc -p tsconfig.build.json",
    lint: "oxlint --type-aware --tsconfig tsconfig.build.json --deny-warnings --report-unused-disable-directives src test",
    "format:check": "oxfmt --check src test",
    test: "npm run build && vitest run --config vitest.config.ts && node --test test/pty-workflow.test.mjs && node --test test/packed-pipeline-adversarial.test.mjs test/packed-consumer-contract.test.mjs",
    "pack:check": "npm run build && node ../../scripts/release/pack-check-example.mjs",
  }),
  "@example/sytui-pty-smoke": Object.freeze({
    build: "tsc -p tsconfig.build.json",
    lint: "oxlint --type-aware --tsconfig tsconfig.oxlint.json --deny-warnings --report-unused-disable-directives src test",
    "format:check": "oxfmt --check src test",
    test: "npm run test:node",
    "test:node":
      "npm run build && node --test test/pty-smoke.test.mjs test/owned-pty-guardian.test.mjs",
    "test:bun": "npm run build && bun test test/pty-smoke.test.mjs",
    "pack:check": "npm run build && node ../../scripts/release/pack-check-example.mjs",
  }),
  "@example/sytui-showcase": Object.freeze({
    build: "tsc -p tsconfig.build.json",
    lint: "oxlint --type-aware --tsconfig tsconfig.build.json --deny-warnings --report-unused-disable-directives src test",
    "format:check": "oxfmt --check src test",
    test: "npm run build && vitest run --config vitest.config.ts && npm run pty",
    "pack:check": "npm run build && node ../../scripts/release/pack-check-example.mjs",
  }),
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonicalJson(value) {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  throw new Error("release value contains a non-JSON value");
}

function assertExactKeys(value, expected, label) {
  if (!isRecord(value)) throw new Error(`release ${label} is malformed`);
  const actual = Object.keys(value).toSorted(compareStrings);
  const keys = [...expected].toSorted(compareStrings);
  if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index])) {
    throw new Error(`release ${label} has unexpected fields`);
  }
  return value;
}

function compareStrings(left, right) {
  return left.localeCompare(right);
}

function readJson(path, label, root) {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    throw new Error(`release ${label} is missing: ${relative(root, path)}`, { cause: error });
  }
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.size === 0) {
    throw new Error(`release ${label} is not a regular file: ${relative(root, path)}`);
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`release ${label} is not valid JSON: ${relative(root, path)}`, {
      cause: error,
    });
  }
}

function packageLockWorkspacePath(root, directory) {
  return relative(root, directory).replaceAll(sep, "/");
}

function packageLockLinkPath(name) {
  if (typeof name !== "string" || name.length === 0 || name.includes("\\")) {
    throw new Error(`release package lockfile package name is invalid: ${String(name)}`);
  }
  return `node_modules/${name}`;
}

function internalDependencySections(manifest, record, internalNames, label) {
  const fields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
  const sections = {};
  for (const field of fields) {
    const manifestDependencies = manifest[field] ?? {};
    const lockDependencies = record[field] ?? {};
    if (!isRecord(manifestDependencies) || !isRecord(lockDependencies)) {
      throw new Error(`release ${label} ${field} section is malformed`);
    }
    sections[field] = Object.fromEntries(
      Object.entries(manifestDependencies).filter(([dependency]) => internalNames.has(dependency)),
    );
    const lockInternal = Object.fromEntries(
      Object.entries(lockDependencies).filter(([dependency]) => internalNames.has(dependency)),
    );
    if (canonicalJson(sections[field]) !== canonicalJson(lockInternal)) {
      throw new Error(`release ${label} ${field} internal dependencies are not bidirectional`);
    }
  }
  return sections;
}

export function assertPackageLock(root, rootManifest, workspaceEntries, entries, packageSet) {
  const lockfile = readJson(join(root, "package-lock.json"), "package lockfile", root);
  if (
    !isRecord(lockfile) ||
    lockfile.name !== rootManifest.name ||
    lockfile.version !== packageSet.version ||
    lockfile.lockfileVersion !== 3 ||
    lockfile.requires !== true ||
    !isRecord(lockfile.packages)
  ) {
    throw new Error("release package lockfile root identity is stale");
  }
  const lockRoot = lockfile.packages[""];
  if (
    !isRecord(lockRoot) ||
    lockRoot.name !== rootManifest.name ||
    lockRoot.version !== packageSet.version ||
    lockRoot.license !== rootManifest.license ||
    canonicalJson(lockRoot.workspaces) !== canonicalJson(rootManifest.workspaces) ||
    canonicalJson(lockRoot.engines) !== canonicalJson(rootManifest.engines)
  ) {
    throw new Error("release package lockfile root record is stale");
  }

  const workspaceByPath = new Map(
    workspaceEntries.map(({ directory, manifest }) => [
      packageLockWorkspacePath(root, directory),
      { directory, manifest },
    ]),
  );
  const workspaceByName = new Map(
    workspaceEntries.map(({ directory, manifest }) => [
      manifest.name,
      {
        directory,
        manifest,
      },
    ]),
  );
  const workspaceNames = new Set(workspaceByName.keys());
  internalDependencySections(rootManifest, lockRoot, workspaceNames, "root package");

  const workspacePaths = workspaceEntries.map(({ directory }) =>
    packageLockWorkspacePath(root, directory),
  );
  const expectedWorkspacePaths = new Set(workspacePaths);
  const actualWorkspacePaths = Object.keys(lockfile.packages).filter(
    (path) => path.startsWith("packages/") || path.startsWith("examples/"),
  );
  if (
    actualWorkspacePaths.length !== expectedWorkspacePaths.size ||
    actualWorkspacePaths.some((path) => !expectedWorkspacePaths.has(path))
  ) {
    throw new Error("release package lockfile workspace records are not exact");
  }

  const expectedLinkRecords = new Map(
    workspaceEntries.map(({ directory, manifest }) => [
      packageLockLinkPath(manifest.name),
      packageLockWorkspacePath(root, directory),
    ]),
  );
  const actualLinkRecords = Object.entries(lockfile.packages).filter(
    ([path, value]) => path.startsWith("node_modules/") && isRecord(value) && value.link === true,
  );
  if (actualLinkRecords.length !== expectedLinkRecords.size) {
    throw new Error("release package lockfile internal link records are not exact");
  }
  for (const [path, resolved] of expectedLinkRecords) {
    const record = lockfile.packages[path];
    if (!isRecord(record)) {
      throw new Error(`release package lockfile internal link is missing: ${path}`);
    }
    assertExactKeys(record, ["link", "resolved"], `package lockfile internal link ${path}`);
    if (record.link !== true || record.resolved !== resolved) {
      throw new Error(`release package lockfile internal link target is stale: ${path}`);
    }
  }
  for (const [path, record] of actualLinkRecords) {
    if (!expectedLinkRecords.has(path)) {
      throw new Error(`release package lockfile has an unexpected internal link: ${path}`);
    }
    assertExactKeys(record, ["link", "resolved"], `package lockfile internal link ${path}`);
  }

  const packageNames = new Set(workspaceNames);
  for (const { directory, manifest } of workspaceEntries) {
    const path = packageLockWorkspacePath(root, directory);
    const record = lockfile.packages[path];
    if (!isRecord(record)) throw new Error(`release package lockfile record is missing: ${path}`);
    if (manifest.name === "@sytui/react") {
      if (
        manifest.dependencies?.["react-reconciler"] !== "0.34.0" ||
        record.dependencies?.["react-reconciler"] !== "0.34.0" ||
        manifest.peerDependencies?.react !== ">=19.3.0 <20" ||
        record.peerDependencies?.react !== ">=19.3.0 <20"
      ) {
        throw new Error(
          "release @sytui/react requires react >=19.3.0 <20 and exact react-reconciler 0.34.0",
        );
      }
    }
    if (
      (manifest.name !== "sytui" && record.name !== manifest.name) ||
      manifest.version !== record.version ||
      manifest.license !== record.license
    ) {
      throw new Error(`release package lockfile record is stale: ${manifest.name}`);
    }
    if (
      (record.engines === undefined) !== (manifest.engines === undefined) ||
      (record.engines !== undefined &&
        manifest.engines !== undefined &&
        canonicalJson(record.engines) !== canonicalJson(manifest.engines))
    ) {
      throw new Error(`release package lockfile engines are stale: ${manifest.name}`);
    }
    internalDependencySections(
      manifest,
      record,
      workspaceNames,
      `package lockfile ${manifest.name}`,
    );
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      for (const [dependency, version] of Object.entries(manifest[field] ?? {})) {
        if (packageNames.has(dependency) && version !== packageSet.version) {
          throw new Error(
            `release package lockfile ${manifest.name} ${dependency} pin is not exact`,
          );
        }
      }
    }
  }

  const packagePaths = new Set(
    entries.map(({ directory }) => packageLockWorkspacePath(root, directory)),
  );
  if (workspaceByPath.size !== workspacePaths.length) {
    throw new Error("release package lockfile workspace records are duplicated");
  }
  for (const { directory, manifest } of entries) {
    const path = packageLockWorkspacePath(root, directory);
    if (!packagePaths.has(path))
      throw new Error(`release package lockfile package is missing: ${manifest.name}`);
  }
}

export function assertReleaseScriptComposition(rootManifest, workspaceEntries) {
  const rootScripts = rootManifest?.scripts;
  if (!isRecord(rootScripts)) throw new Error("release root scripts are missing");
  for (const [name, expected] of Object.entries(REQUIRED_ROOT_RELEASE_SCRIPTS)) {
    if (rootScripts[name] !== expected) {
      throw new Error(`release root script ${name} is not the canonical validator`);
    }
  }
  const byName = new Map(workspaceEntries.map(({ manifest }) => [manifest.name, manifest]));
  for (const [name, requiredScripts] of Object.entries(REQUIRED_PACKAGE_RELEASE_SCRIPTS)) {
    const manifest = byName.get(name);
    if (manifest === undefined) {
      throw new Error(`release package script manifest is missing: ${name}`);
    }
    if (!isRecord(manifest.scripts)) {
      throw new Error(`release package scripts are missing: ${name}`);
    }
    for (const [scriptName, expected] of Object.entries(requiredScripts)) {
      if (manifest.scripts[scriptName] !== expected) {
        throw new Error(`release ${name} script ${scriptName} is not the canonical validator`);
      }
    }
  }
  for (const [name, requiredScripts] of Object.entries(REQUIRED_EXAMPLE_RELEASE_SCRIPTS)) {
    const manifest = byName.get(name);
    if (manifest === undefined) {
      throw new Error(`release example script manifest is missing: ${name}`);
    }
    if (!isRecord(manifest.scripts)) {
      throw new Error(`release example scripts are missing: ${name}`);
    }
    for (const [scriptName, expected] of Object.entries(requiredScripts)) {
      if (manifest.scripts[scriptName] !== expected) {
        throw new Error(`release ${name} script ${scriptName} is not the canonical validator`);
      }
    }
  }
}

export { CANONICAL_BUN_ENGINE, CANONICAL_NODE_ENGINE, CANONICAL_RELEASE_PACKAGE_NAMES };
