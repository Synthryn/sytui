import { lstatSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { canonicalJson } from "../lib/canonical-json.mjs";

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
  knip: "knip --config config/knip.json --production --include files && knip --config config/knip.json",
  build: "node scripts/build/build-packages.mjs",
  "build:typescript": "node scripts/build/build-typescript-packages.mjs",
  typecheck: "tsc -p tsconfig.json --noEmit && tsc -p showcase/tsconfig.json --noEmit",
  test: "npm run test:release && npm run test --workspace=sytui --workspace=showcase --if-present",
  "test:prepared": "node scripts/check/run-prepared-package-tests.mjs --root",
  "test:ci-unit":
    "npm run test:release && npm run build --workspace=showcase && npm run test:unit --workspace=sytui --workspace=showcase --if-present",
  "test:ci-pty":
    "npm run build --workspace=showcase && npm run test:pty --workspace=sytui --workspace=showcase --if-present",
  "test:prepared:unit": "node scripts/check/run-prepared-package-tests.mjs --root=test:ci-unit",
  "test:prepared:pty": "node scripts/check/run-prepared-package-tests.mjs --root=test:ci-pty",
  "native:authoring-data:check": "node scripts/spec/generate-native-authoring-data.mjs --check",
  "tailwind:property-order:check":
    "node scripts/build/generate-tailwind-property-order.mjs --check",
  "tailwind:property-order:validate": "node scripts/build/tailwind-property-order-validate.mjs",
  "tailwind:support:check": "tsx scripts/build/generate-tailwind-support.mjs --check",
  "docs:examples:check": "node scripts/check/docs-examples.mjs",
  "test:release":
    "node --test scripts/check/check-graph.test.mjs scripts/check/check-parallel.test.mjs scripts/check/check-scheduler.test.mjs scripts/check/docs-examples.test.mjs scripts/docs/build.test.mjs scripts/docs/components.test.mjs scripts/bench/run.test.mjs scripts/bench/completion.test.mjs scripts/bench/check-budgets.test.mjs scripts/bench/pty-latency/stats.test.mjs scripts/ci/ci-tier.test.mjs scripts/check/check-tiers.test.mjs scripts/check/run-quarantine.test.mjs scripts/ci/ci-stage-receipt.test.mjs scripts/release/release-check.test.mjs scripts/release/release-check-source.test.mjs scripts/release/release-contract.test.mjs scripts/build/tailwind-property-order.test.mjs scripts/build/generate-tailwind-support.test.mjs scripts/release/release-native-aggregate.test.mjs scripts/ci/release-ci-environment.test.mjs scripts/release/release-toolchain.test.mjs scripts/check/prepared-output.test.mjs scripts/release/packaged-closure.test.mjs scripts/release/clean-consumer.test.mjs scripts/build/clean.test.mjs scripts/release/local-package-bundle.test.mjs scripts/build/checkout-bootstrap.test.mjs scripts/check/check-rust.test.mjs scripts/check/lint-tests.test.mjs scripts/spec/spec-hashes.test.mjs scripts/lib/canonical-json.test.mjs",
  lint: "oxlint --type-aware --deny-warnings .",
  "lint:tests": "node scripts/check/lint-tests.mjs",
  "check:rust-lines":
    "node --test scripts/check/check-rust-line-cap.test.mjs && node scripts/check/check-rust-line-cap.mjs",
  "check:suppressions":
    "node --test scripts/check/check-suppressions.test.mjs && node scripts/check/check-suppressions.mjs",
  "check:comments":
    "node --test scripts/check/check-comments.test.mjs && node scripts/check/check-comments.mjs",
  "check:rust-docs":
    "node --test scripts/check/check-rust-docs.test.mjs && node scripts/check/check-rust-docs.mjs",
  "check:todo-markers":
    "node --test scripts/check/check-todo-markers.test.mjs && node scripts/check/check-todo-markers.mjs",
  "format:check": "oxfmt --check .",
  pack: "npm run pack:check --workspace=sytui --workspace=showcase --if-present",
  "check:light": "node scripts/check/check-tiers.mjs light",
  "check:medium": "node scripts/check/check-tiers.mjs medium",
  "check:heavy": "node scripts/check/check-tiers.mjs heavy",
  "test:quarantine": "node scripts/check/run-quarantine.mjs",
  "check:rust": "node scripts/check/check-rust.mjs",
  check: "node scripts/check/check-parallel.mjs",
  "check:serial":
    "npm run check:dependencies && npm run knip && npm run protocol:check --workspace=sytui && npm run native:authoring-data:check && npm run build && npm run typecheck && npm run lint && npm run lint:tests && npm run check:rust-lines && npm run check:suppressions && npm run check:todo-markers && npm run check:comments && npm run check:rust-docs && npm run format:check && npm run tailwind:property-order:check && npm run tailwind:property-order:validate && npm run tailwind:support:check && npm run docs:examples:check && npm run docs:reference:check && npm run docs:components:check && npm run spec:hashes && npm run test:prepared && npm run pack",
});
const REQUIRED_PACKAGE_RELEASE_SCRIPTS = Object.freeze({
  sytui: Object.freeze({
    build: "npm run build:typescript && npm run build:native",
    "build:typescript": "tsc -p tsconfig.build.json && node scripts/bundle-package.mjs",
    lint: "oxlint --type-aware --deny-warnings src test scripts",
    "format:check": "oxfmt --config ../../.oxfmtrc.json --check src test scripts",
    "metadata:check": "node --test test/package-metadata.test.mjs",
    test: "npm run test:unit && npm run test:pty",
    "test:unit":
      "node ../../scripts/check/run-prepared-package-tests.mjs && vitest run --config vitest.config.ts && node --test scripts/native-provenance.test.mjs scripts/native-provenance-git-trust.test.mjs scripts/native-provenance-attestation.test.mjs scripts/pack-check.test.mjs test/host/native-import-cycle.test.mjs test/host/host-barrel.test.mjs test/native-provenance-drift.test.mjs test/public-contract-types.test.mjs test/public-import.test.mjs && node --test --test-concurrency=2 test/starter-import.test.mjs",
    "test:pty":
      "npm run test:native-selection:pty && npm run test:terminal:pty && npm run test:lifecycle:pty && npm run test:pty-harness",
    "test:pty-harness": "node --test --test-concurrency=1 test/pty/owned-pty-guardian.test.mjs",
    "test:lifecycle:pty":
      "node --test --test-concurrency=1 test/cursor-probe-pty.test.mjs test/run-exit-pty.test.mjs test/native-mouse-restore-pty.test.mjs test/stalled-output-pty.test.mjs",
    "pack:check": "npm run metadata:check && node scripts/pack-check.mjs",
  }),
});
const CANONICAL_RELEASE_PACKAGE_NAMES = Object.freeze(
  Object.keys(REQUIRED_PACKAGE_RELEASE_SCRIPTS),
);
const REQUIRED_SHOWCASE_RELEASE_SCRIPTS = Object.freeze({
  "sytui-showcase": Object.freeze({
    build: "tsc -p tsconfig.build.json",
    lint: "oxlint --type-aware --tsconfig tsconfig.build.json --deny-warnings --report-unused-disable-directives src test",
    "format:check": "oxfmt --check src test",
    test: "npm run build && npm run test:unit && npm run test:pty",
    "test:unit":
      "vitest run --config vitest.config.ts && node --test test/packed-pipeline-adversarial.test.mjs test/packed-consumer-contract.test.mjs",
    "test:pty": "npm run pty",
  }),
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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
    (path) => path.startsWith("packages/") || path === "showcase",
  );
  if (
    actualWorkspacePaths.length !== expectedWorkspacePaths.size ||
    actualWorkspacePaths.some((path) => !expectedWorkspacePaths.has(path))
  ) {
    throw new Error("release package lockfile workspace records are not exact");
  }

  assertPackageLockLinks(root, lockfile, workspaceEntries);

  assertPackageLockWorkspaceRecords(root, lockfile, workspaceEntries, workspaceNames, packageSet);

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

function assertPackageLockLinks(root, lockfile, workspaceEntries) {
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
}

function assertPackageLockWorkspaceRecords(
  root,
  lockfile,
  workspaceEntries,
  workspaceNames,
  packageSet,
) {
  const packageNames = new Set(workspaceNames);
  for (const { directory, manifest } of workspaceEntries) {
    const path = packageLockWorkspacePath(root, directory);
    const record = lockfile.packages[path];
    if (!isRecord(record)) throw new Error(`release package lockfile record is missing: ${path}`);
    if (manifest.name === "sytui") {
      if (
        manifest.dependencies?.["react-reconciler"] !== "0.34.0" ||
        record.dependencies?.["react-reconciler"] !== "0.34.0" ||
        manifest.peerDependencies?.react !== ">=19.3.0 <20" ||
        record.peerDependencies?.react !== ">=19.3.0 <20"
      ) {
        throw new Error(
          "release sytui requires react >=19.3.0 <20 and exact react-reconciler 0.34.0",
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
  for (const [name, requiredScripts] of Object.entries(REQUIRED_SHOWCASE_RELEASE_SCRIPTS)) {
    const manifest = byName.get(name);
    if (manifest === undefined) {
      throw new Error(`release showcase script manifest is missing: ${name}`);
    }
    if (!isRecord(manifest.scripts)) {
      throw new Error(`release showcase scripts are missing: ${name}`);
    }
    for (const [scriptName, expected] of Object.entries(requiredScripts)) {
      if (manifest.scripts[scriptName] !== expected) {
        throw new Error(`release ${name} script ${scriptName} is not the canonical validator`);
      }
    }
  }
}

export { CANONICAL_BUN_ENGINE, CANONICAL_NODE_ENGINE, CANONICAL_RELEASE_PACKAGE_NAMES };
