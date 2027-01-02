import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { parseAllDocuments } from "yaml";
import { canonicalJson } from "../lib/canonical-json.mjs";

export const CANONICAL_NODE_ENGINE = ">=22.22.1 <23 || >=24.15.0 <25 || >=26.0.0 <27";
export const CANONICAL_BUN_ENGINE = ">=1.3 <2";

export function supportsCanonicalNodeVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version);
  if (match === null) return false;
  const [, majorText, minorText, patchText] = match;
  const major = Number(majorText);
  const minor = Number(minorText);
  const patch = Number(patchText);
  if (major === 22) return minor > 22 || (minor === 22 && patch >= 1);
  if (major === 24) return minor >= 15;
  return major === 26;
}
const REQUIRED_ROOT_RELEASE_SCRIPTS = Object.freeze({
  "check:dependencies":
    "node --test scripts/check/check-first-party-dependencies.test.mjs && node scripts/check/check-first-party-dependencies.mjs",
  knip: "knip --config config/knip.json --production --include files && knip --config config/knip.json",
  build: "node scripts/build/build-packages.mjs",
  "toolchain:gnu": "node scripts/build/fetch-gnu-toolchain.mjs",
  "build:typescript": "node scripts/build/build-typescript-packages.mjs",
  typecheck:
    "tsc -p tsconfig.json --noEmit && tsc -p showcase/tsconfig.json --noEmit && tsc -p showcase/tsconfig.dist.json --noEmit",
  test: "pnpm run test:release && pnpm run test:release:slow && pnpm --filter=@synthryn/sytui --filter=@synthryn/sytui-showcase run --if-present test",
  "test:prepared": "node scripts/check/run-prepared-package-tests.mjs --root",
  "test:ci-unit":
    "pnpm run test:release && pnpm run test:release:slow && pnpm run test:ci-unit:packages",
  "test:ci-unit:packages":
    "pnpm --filter=@synthryn/sytui-showcase run build && pnpm --filter=@synthryn/sytui --filter=@synthryn/sytui-showcase run --if-present test:unit",
  "test:release:slow":
    "node --test scripts/check/prepared-output.test.mjs scripts/release/local-package-bundle.test.mjs scripts/bench/completion-smoke.test.mjs",
  "test:ci-pty":
    "pnpm --filter=@synthryn/sytui-showcase run build && pnpm exec node scripts/check/run-each-script.mjs packages/sytui#test:pty showcase#test:pty",
  "test:prepared:unit":
    "node scripts/check/run-prepared-package-tests.mjs --root=test:ci-unit:packages",
  "test:prepared:pty": "node scripts/check/run-prepared-package-tests.mjs --root=test:ci-pty",
  "native:authoring-data:check": "node scripts/spec/generate-native-authoring-data.mjs --check",
  "tailwind:property-order:check":
    "node scripts/build/generate-tailwind-property-order.mjs --check",
  "tailwind:property-order:validate": "node scripts/build/tailwind-property-order-validate.mjs",
  "tailwind:support:check": "tsx scripts/build/generate-tailwind-support.mjs --check",
  "docs:examples:check": "node scripts/check/docs-examples.mjs && node scripts/check/skill.mjs",
  "api:check": "node scripts/check/api-report.mjs",
  "test:release":
    "node --test scripts/version.test.mjs scripts/check/unsafe-code.test.mjs scripts/check/check-graph.test.mjs scripts/check/check-parallel.test.mjs scripts/check/check-scheduler.test.mjs scripts/check/docs-examples.test.mjs scripts/check/skill.test.mjs scripts/check/api-report.test.mjs scripts/docs/build.test.mjs scripts/docs/components.test.mjs scripts/bench/run.test.mjs scripts/bench/completion.test.mjs scripts/bench/check-budgets.test.mjs scripts/bench/check-counts.test.mjs scripts/bench/check-instructions.test.mjs scripts/bench/memory/figures.test.mjs scripts/bench/pty-latency/stats.test.mjs scripts/check/check-tiers.test.mjs scripts/check/native-size.test.mjs scripts/release/npm-stage.test.mjs scripts/release/release-check.test.mjs scripts/release/release-contract.test.mjs scripts/release/release-tree.test.mjs scripts/release/changelog.test.mjs scripts/build/build-requirements.test.mjs scripts/build/fetch-gnu-toolchain.test.mjs scripts/build/tailwind-property-order.test.mjs scripts/build/generate-tailwind-support.test.mjs scripts/release/release-native-aggregate.test.mjs scripts/release/release-toolchain.test.mjs scripts/release/packaged-closure.test.mjs scripts/release/clean-consumer.test.mjs scripts/build/clean.test.mjs scripts/build/checkout-bootstrap.test.mjs scripts/check/check-rust.test.mjs scripts/check/lint-tests.test.mjs scripts/spec/spec-hashes.test.mjs scripts/lib/canonical-json.test.mjs",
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
  pack: "pnpm --filter=@synthryn/sytui --filter=@synthryn/sytui-showcase run --if-present pack:check",
  "check:light": "node scripts/check/check-tiers.mjs light",
  "check:medium": "node scripts/check/check-tiers.mjs medium",
  "check:heavy": "node scripts/check/check-tiers.mjs heavy",
  "check:rust": "node scripts/check/check-rust.mjs",
  check: "node scripts/check/check-parallel.mjs",
  "check:serial":
    "pnpm run version:check && pnpm run check:dependencies && pnpm run knip && pnpm --filter=@synthryn/sytui run protocol:check && pnpm run native:authoring-data:check && pnpm run build && pnpm run typecheck && pnpm run lint && pnpm run lint:tests && pnpm run check:rust-lines && pnpm run check:suppressions && pnpm run check:todo-markers && pnpm run check:comments && pnpm run check:rust-docs && pnpm run format:check && pnpm run tailwind:property-order:check && pnpm run tailwind:property-order:validate && pnpm run tailwind:support:check && pnpm run docs:examples:check && pnpm run docs:reference:check && pnpm run api:check && pnpm run spec:hashes && pnpm run test:prepared && pnpm run pack",
});
const REQUIRED_PACKAGE_RELEASE_SCRIPTS = Object.freeze({
  "@synthryn/sytui": Object.freeze({
    build: "pnpm run build:typescript && pnpm run build:native",
    "build:typescript": "tsc -p tsconfig.build.json && node scripts/bundle-package.mjs",
    lint: "oxlint --type-aware --deny-warnings src test scripts",
    "format:check": "oxfmt --config ../../.oxfmtrc.json --check src test scripts",
    "metadata:check": "node --test test/package-metadata.test.mjs",
    test: "pnpm run test:unit && pnpm run test:pty",
    "test:unit":
      "node ../../scripts/check/run-prepared-package-tests.mjs && vitest run --config vitest.config.ts && node --test --test-timeout=300000 scripts/native-provenance.test.mjs scripts/native-provenance-git-trust.test.mjs scripts/native-provenance-attestation.test.mjs scripts/pack-check.test.mjs test/host/native-import-cycle.test.mjs test/host/host-barrel.test.mjs test/native-provenance-drift.test.mjs test/public-contract-types.test.mjs test/public-import.test.mjs && node --test --test-concurrency=2 --test-timeout=300000 test/starter-import.test.mjs",
    "test:pty":
      "node ../../scripts/check/run-each-script.mjs test:native-selection:pty test:terminal:pty test:lifecycle:pty test:tmux:pty test:pty-harness",
    "test:pty-harness":
      "node --test --test-concurrency=1 --test-timeout=300000 test/pty/pty-smoke.test.mjs test/pty/owned-pty-guardian.test.mjs test/pty/feed-tail.test.mjs test/pty/suspend-key.test.mjs test/pty/terminal-loan.test.mjs test/pty/arbitrary-input.test.mjs test/pty/suspend-animate.test.mjs test/pty/feed-follow-resize.test.mjs",
    "test:tmux:pty":
      "node --test --test-concurrency=1 --test-timeout=300000 test/tmux-attach-pty.test.mjs test/tmux-footer-resize-pty.test.mjs test/tmux-torn-write-pty.test.mjs test/tmux-menu-pty.test.mjs test/inherited-tmux-pty.test.mjs test/tmux-pictures-pty.test.mjs",
    "test:lifecycle:pty":
      "node --test --test-concurrency=1 --test-timeout=300000 test/cursor-probe-pty.test.mjs test/typeahead-pty.test.mjs test/screen-mode-change-pty.test.mjs test/waiting-input-pty.test.mjs test/console-pty.test.mjs test/linear-pty.test.mjs test/run-exit-pty.test.mjs test/busy-exit-pty.test.mjs test/interrupted-exit-pty.test.mjs test/controlling-terminal-pty.test.mjs test/start-anywhere-pty.test.mjs test/run-failure-exit-pty.test.mjs test/element-limit-pty.test.mjs test/native-mouse-restore-pty.test.mjs test/stalled-output-pty.test.mjs test/held-output-pty.test.mjs test/unread-size-pty.test.mjs test/full-queue-pty.test.mjs test/idle-caret-pty.test.mjs test/ssh-modes-pty.test.mjs test/pointer-shape-pty.test.mjs test/modal-caret-repaint-pty.test.mjs test/native-split-footer-pty.test.mjs test/footer-hand-over-pty.test.mjs test/presentation-order-pty.test.mjs test/terminal-drill-pty.test.mjs test/pty/mouse-release.test.mjs test/pty/pixel-mouse.test.mjs",
    "pack:check": "pnpm run metadata:check && node scripts/pack-check.mjs",
    "pack:install:node": "node test/pty/packed-install-smoke.mjs node",
  }),
});
export const CANONICAL_RELEASE_PACKAGE_NAMES = Object.freeze(
  Object.keys(REQUIRED_PACKAGE_RELEASE_SCRIPTS),
);
const REQUIRED_SHOWCASE_RELEASE_SCRIPTS = Object.freeze({
  "@synthryn/sytui-showcase": Object.freeze({
    build: "tsc -p tsconfig.build.json && node scripts/copy-page-sources.mjs",
    lint: "oxlint --type-aware --tsconfig tsconfig.build.json --deny-warnings --report-unused-disable-directives src test scripts",
    "format:check": "oxfmt --check src test scripts",
    test: "pnpm run build && pnpm run test:unit && pnpm run test:pty",
    "test:unit":
      "vitest run --config vitest.config.ts && node --test --test-timeout=300000 test/packed-pipeline-adversarial.test.mjs test/packed-consumer-contract.test.mjs test/packed-files.test.mjs",
    "test:pty": "pnpm run pty",
  }),
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function compareStrings(left, right) {
  return left.localeCompare(right);
}

const MANIFEST_LOCK_FIELDS = ["dependencies", "devDependencies", "optionalDependencies"];

function workspaceLockPath(root, directory) {
  return relative(root, directory).replaceAll(sep, "/") || ".";
}

// pnpm 12 prepends a separate document for its own toolchain.
function readLockfile(root) {
  const path = join(root, "pnpm-lock.yaml");
  let documents;
  try {
    documents = parseAllDocuments(readFileSync(path, "utf8")).map((document) => document.toJS());
  } catch (error) {
    throw new Error("release package lockfile is missing or not valid YAML", { cause: error });
  }
  const lockfile = documents.findLast(
    (document) => isRecord(document) && isRecord(document.importers),
  );
  if (lockfile === undefined || lockfile.lockfileVersion !== "9.0") {
    throw new Error("release package lockfile root identity is stale");
  }
  return lockfile;
}

// Repeats the release-relevant part of pnpm's frozen-install drift check, for checkouts that never
// ran an install.
export function assertPackageLock(root, rootManifest, workspaceEntries, entries) {
  const lockfile = readLockfile(root);
  const projects = [
    { path: ".", directory: root, manifest: rootManifest },
    ...workspaceEntries.map(({ directory, manifest }) => ({
      path: workspaceLockPath(root, directory),
      directory,
      manifest,
    })),
  ];
  const expectedPaths = projects.map(({ path }) => path).toSorted(compareStrings);
  const actualPaths = Object.keys(lockfile.importers).toSorted(compareStrings);
  if (canonicalJson(expectedPaths) !== canonicalJson(actualPaths)) {
    throw new Error("release package lockfile workspace records are not exact");
  }
  const versionByName = new Map(
    workspaceEntries.map(({ manifest }) => [manifest.name, manifest.version]),
  );
  const pathByName = new Map(
    workspaceEntries.map(({ directory, manifest }) => [
      manifest.name,
      workspaceLockPath(root, directory),
    ]),
  );
  for (const { path, directory, manifest } of projects) {
    const importer = lockfile.importers[path];
    if (!isRecord(importer)) throw new Error(`release package lockfile record is missing: ${path}`);
    if (path === "packages/sytui") assertReactPins(manifest, importer);
    for (const field of MANIFEST_LOCK_FIELDS) {
      const declared = manifest[field] ?? {};
      const locked = importer[field] ?? {};
      if (!isRecord(declared) || !isRecord(locked)) {
        throw new Error(`release package lockfile ${manifest.name} ${field} section is malformed`);
      }
      const lockedSpecifiers = Object.fromEntries(
        Object.entries(locked).map(([name, record]) => [name, record?.specifier]),
      );
      if (canonicalJson(declared) !== canonicalJson(lockedSpecifiers)) {
        throw new Error(`release package lockfile ${manifest.name} ${field} are stale`);
      }
      for (const [dependency, specifier] of Object.entries(declared)) {
        if (!versionByName.has(dependency)) continue;
        if (specifier !== versionByName.get(dependency)) {
          throw new Error(
            `release package lockfile ${manifest.name} ${dependency} pin is not exact`,
          );
        }
        const target = `link:${relative(directory, join(root, pathByName.get(dependency))).replaceAll(sep, "/")}`;
        if (locked[dependency].version !== target) {
          throw new Error(
            `release package lockfile internal link target is stale: ${manifest.name} -> ${dependency}`,
          );
        }
      }
    }
  }
  for (const { directory, manifest } of entries) {
    if (!actualPaths.includes(workspaceLockPath(root, directory))) {
      throw new Error(`release package lockfile package is missing: ${manifest.name}`);
    }
  }
}

function assertReactPins(manifest, importer) {
  if (
    manifest.dependencies?.["react-reconciler"] !== "0.34.0" ||
    importer.dependencies?.["react-reconciler"]?.specifier !== "0.34.0" ||
    manifest.peerDependencies?.react !== ">=19.3.0 <20"
  ) {
    throw new Error(
      "release @synthryn/sytui requires react >=19.3.0 <20 and exact react-reconciler 0.34.0",
    );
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
  assertPackageScripts(byName, REQUIRED_PACKAGE_RELEASE_SCRIPTS, "package");
  assertPackageScripts(byName, REQUIRED_SHOWCASE_RELEASE_SCRIPTS, "showcase");
}

function assertPackageScripts(byName, required, kind) {
  for (const [name, requiredScripts] of Object.entries(required)) {
    const manifest = byName.get(name);
    if (manifest === undefined) {
      throw new Error(`release ${kind} script manifest is missing: ${name}`);
    }
    if (!isRecord(manifest.scripts)) {
      throw new Error(`release ${kind} scripts are missing: ${name}`);
    }
    for (const [scriptName, expected] of Object.entries(requiredScripts)) {
      if (manifest.scripts[scriptName] !== expected) {
        throw new Error(`release ${name} script ${scriptName} is not the canonical validator`);
      }
    }
  }
}
