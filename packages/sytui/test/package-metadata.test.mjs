import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parseSync, Visitor } from "oxc-parser";
import {
  assertPackageInventory,
  assertRuntimeDependencyGraph,
  packageBuildOrder,
  packageEntries,
  publicExportSubpaths,
  publicExportTargets,
  readPackedArchiveEntries,
} from "../scripts/pack-smoke-support.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_ROOT = resolve(PACKAGE_ROOT, "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const CI_WORKFLOW = join(REPOSITORY_ROOT, ".forgejo/workflows/ci.yml");
const ROOT_MANIFEST = join(REPOSITORY_ROOT, "package.json");
const NATIVE_CONFIG = join(REPOSITORY_ROOT, "packages/sytui-host-node/native-artifacts.json");
const SPEC_MANIFEST = join(REPOSITORY_ROOT, "spec/sytui/manifest.json");
const NATIVE_SLICE_MANIFEST = join(REPOSITORY_ROOT, "spec/sytui/native-slice-manifest.json");
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const NODE_ENGINE = ">=22.22.1 <23";
const BUN_ENGINE = ">=1.3 <2";
const EXPECTED_PACKAGE_NAMES = Object.freeze([
  "sytui",
  "@sytui/controllers",
  "@sytui/core",
  "@sytui/host-node",
  "@sytui/jsx",
  "@sytui/react",
  "@sytui/spec",
  "@sytui/testing",
  "@sytui/ui",
]);
const EXPECTED_WORKSPACE_PACKAGE_NAMES = EXPECTED_PACKAGE_NAMES;
const EXPECTED_PACKAGE_ENGINES = Object.freeze(
  Object.fromEntries(
    EXPECTED_PACKAGE_NAMES.map((name) => [
      name,
      Object.freeze(
        name === "@sytui/host-node"
          ? { node: NODE_ENGINE, bun: BUN_ENGINE }
          : { node: NODE_ENGINE },
      ),
    ]),
  ),
);

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function packageManifests(packagesRoot = PACKAGES_ROOT) {
  const releaseNames = new Set(EXPECTED_PACKAGE_NAMES);
  const discovered = readdirSync(packagesRoot, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(join(packagesRoot, entry.name, "package.json")),
    )
    .map((entry) => ({
      directory: entry.name,
      manifest: readJson(join(packagesRoot, entry.name, "package.json")),
    }))
    .toSorted((left, right) => left.directory.localeCompare(right.directory));
  assert.deepEqual(
    discovered
      .map(({ manifest }) => manifest.name)
      .toSorted((left, right) => left.localeCompare(right)),
    EXPECTED_WORKSPACE_PACKAGE_NAMES.toSorted((left, right) => left.localeCompare(right)),
    "workspace package set must be canonical",
  );
  const react = discovered.find(({ manifest }) => manifest.name === "@sytui/react");
  assert.equal(react?.manifest.private, true, "@sytui/react must remain private staging");
  return discovered
    .filter(({ manifest }) => releaseNames.has(manifest.name))
    .map(({ manifest }) => manifest);
}

function workspaceManifests() {
  return ["packages", "examples"]
    .flatMap((root) =>
      readdirSync(join(REPOSITORY_ROOT, root), { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() &&
            existsSync(join(REPOSITORY_ROOT, root, entry.name, "package.json")),
        )
        .map((entry) => {
          const directory = join(REPOSITORY_ROOT, root, entry.name);
          return Object.freeze({
            directory,
            manifest: readJson(join(directory, "package.json")),
          });
        }),
    )
    .toSorted((left, right) => left.directory.localeCompare(right.directory));
}

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:js|mjs|ts|tsx)$/u.test(entry.name) ? [path] : [];
  });
}

function parserLanguage(path) {
  return path.endsWith(".tsx") ? "tsx" : path.endsWith(".ts") ? "ts" : "js";
}

function stringLiteralValue(node) {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type !== "TemplateLiteral" || node.expressions.length !== 0) return null;
  const quasi = node.quasis[0];
  return quasi?.value.cooked ?? quasi?.value.raw ?? null;
}

function sourcePackageImports(directory, packageNames, ignoredName) {
  const imports = new Set();
  const names = packageNames.toSorted((left, right) => right.length - left.length);
  const addImport = (specifier) => {
    if (typeof specifier !== "string") return;
    const packageName = names.find(
      (name) => specifier === name || specifier.startsWith(`${name}/`),
    );
    if (packageName !== undefined && packageName !== ignoredName) imports.add(packageName);
  };
  for (const path of sourceFiles(join(directory, "src"))) {
    const source = readFileSync(path, "utf8");
    const parsed = parseSync(path, source, {
      lang: parserLanguage(path),
      sourceType: "unambiguous",
    });
    for (const declaration of parsed.module.staticImports) {
      addImport(declaration.moduleRequest.value);
    }
    for (const declaration of parsed.module.staticExports) {
      for (const entry of declaration.entries) {
        const specifier = entry.moduleRequest?.value;
        if (specifier !== undefined) addImport(specifier);
      }
    }
    const visitor = new Visitor({
      ImportExpression(node) {
        addImport(stringLiteralValue(node.source));
      },
    });
    visitor.visit(parsed.program);
  }
  return imports;
}

function internalDependencyEntries(manifest) {
  return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]
    .flatMap((field) => Object.entries(manifest[field] ?? {}))
    .filter(([dependency]) => EXPECTED_PACKAGE_NAMES.includes(dependency));
}

const LOCKFILE_WORKSPACE_FIELDS = Object.freeze([
  "name",
  "version",
  "license",
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "peerDependenciesMeta",
  "engines",
]);

function assertRuntimeDependencyDeclarations(entries) {
  const packageNames = [...entries.keys()];
  for (const [name, entry] of entries) {
    const imports = sourcePackageImports(
      entry.directory,
      [
        ...packageNames,
        "react-reconciler",
        "@internationalized/date",
        "postcss",
        "react-stately",
        "tailwindcss",
      ],
      name,
    );
    const declared = new Set(Object.keys(entry.manifest.dependencies || {}));
    for (const imported of imports) {
      assert.equal(
        declared.has(imported),
        true,
        `${name} imports ${imported} without a runtime dependency`,
      );
    }
    for (const dependency of declared) {
      assert.equal(
        imports.has(dependency),
        true,
        `${name} declares an unused runtime dependency ${dependency}`,
      );
    }
  }
}

function assertWorkspaceLockEntry(lockEntry, manifest, workspacePath) {
  for (const field of LOCKFILE_WORKSPACE_FIELDS) {
    if (field === "name" && lockEntry[field] === undefined) continue;
    assert.deepEqual(lockEntry[field] || {}, manifest[field] || {}, `${workspacePath} ${field}`);
  }
}

function assertWorkspaceManifestLockfile({
  rootManifest = readJson(ROOT_MANIFEST),
  lockfile = readJson(join(REPOSITORY_ROOT, "package-lock.json")),
  manifests = workspaceManifests(),
} = {}) {
  assert.equal(lockfile.lockfileVersion, 3);
  assert.deepEqual(lockfile.packages[""].workspaces, rootManifest.workspaces);
  assert.deepEqual(lockfile.packages[""].devDependencies, rootManifest.devDependencies);

  const names = manifests.map(({ manifest }) => manifest.name);
  assert.equal(new Set(names).size, names.length, "workspace package names must be unique");
  for (const { directory, manifest } of manifests) {
    const workspacePath = relative(REPOSITORY_ROOT, directory).split(sep).join("/");
    const lockEntry = lockfile.packages[workspacePath];
    assert.ok(lockEntry, `lockfile is missing ${workspacePath}`);
    assertWorkspaceLockEntry(lockEntry, manifest, workspacePath);
    const link = lockfile.packages[`node_modules/${manifest.name}`];
    assert.deepEqual(link, { resolved: workspacePath, link: true }, `${manifest.name} link`);
  }

  const workspaceNames = new Set(names);
  for (const path of Object.keys(lockfile.packages)) {
    if (!path.startsWith("node_modules/") || lockfile.packages[path]?.link !== true) continue;
    const name = path.slice("node_modules/".length);
    assert.equal(workspaceNames.has(name), true, `stale internal package link: ${name}`);
  }
}

function assertExportAndArchivePaths() {
  for (const manifest of packageManifests()) {
    const subpaths = publicExportSubpaths(manifest.exports);
    assert.equal(new Set(subpaths).size, subpaths.length, `${manifest.name} export subpaths`);
    const targets = publicExportTargets(manifest.exports);
    const targetPaths = targets.map(({ target }) => target);
    assert.equal(new Set(targetPaths).size, targetPaths.length, `${manifest.name} export targets`);
    for (const target of targetPaths) {
      assert.match(target, /^\.\//u, `${manifest.name} export target`);
      assert.doesNotMatch(target, /(?:^|\/)\.\.(?:\/|$)/u, `${manifest.name} export target`);
      assert.doesNotMatch(target, /\\/u, `${manifest.name} export target`);
    }
    assert.equal(
      new Set(manifest.files).size,
      manifest.files.length,
      `${manifest.name} files allowlist contains duplicate paths`,
    );
  }
}

function duplicateArchiveListing() {
  return readPackedArchiveEntries("unused.tgz", "@sytui/core", {}, (_command, args) =>
    args[0] === "-tf"
      ? "package/dist/index.js\npackage/dist/index.js\n"
      : "-rw-r--r-- user/group 1 2026-01-01 package/dist/index.js\n-rw-r--r-- user/group 1 2026-01-01 package/dist/index.js\n",
  );
}

function assertPackedGraph() {
  const entries = packageEntries();
  assertPackageInventory(EXPECTED_PACKAGE_NAMES, entries);
  assertRuntimeDependencyGraph(EXPECTED_PACKAGE_NAMES, entries);
  const buildOrder = packageBuildOrder(EXPECTED_PACKAGE_NAMES, entries);
  assert.equal(new Set(buildOrder).size, buildOrder.length, "package build order is duplicated");
  const positions = new Map(buildOrder.map((name, index) => [name, index]));
  for (const name of EXPECTED_PACKAGE_NAMES) {
    const position = positions.get(name);
    assert.notEqual(position, undefined);
    for (const dependency of Object.keys(entries.get(name)?.manifest.dependencies || {})) {
      if (name === "@sytui/react" && dependency === "react-reconciler") continue;
      if (
        name === "sytui" &&
        (dependency === "@internationalized/date" ||
          dependency === "postcss" ||
          dependency === "react-stately" ||
          dependency === "tailwindcss")
      )
        continue;
      const dependencyPosition = positions.get(dependency);
      assert.notEqual(dependencyPosition, undefined);
      assert.ok(dependencyPosition < position, `${dependency} must build before ${name}`);
    }
  }
  assert.throws(duplicateArchiveListing, /duplicate entry/u);
}

test("keeps the private package set on one release metadata contract", () => {
  const metadata = readJson(join(PACKAGE_ROOT, "release-metadata.json"));
  const manifests = packageManifests();

  assert.equal(metadata.schemaVersion, 1);
  assert.equal(metadata.currentChannel, "incubation-alpha");
  assert.deepEqual(metadata.packageSet.packageNames, EXPECTED_PACKAGE_NAMES);
  assert.equal(metadata.packageSet.version, "0.0.0");
  assert.equal(metadata.packageSet.private, true);
  assert.equal(metadata.packageSet.nodeEngine, NODE_ENGINE);
  assert.equal(metadata.packageSet.bunEngine, BUN_ENGINE);
  assert.equal(metadata.packageSet.internalDependencyPins, "exact");
  assert.deepEqual(
    manifests.map((manifest) => manifest.name),
    EXPECTED_PACKAGE_NAMES,
  );

  for (const manifest of manifests) {
    assert.equal(manifest.version, metadata.packageSet.version, manifest.name);
    assert.equal(manifest.private, metadata.packageSet.private, manifest.name);
    assert.deepEqual(manifest.engines, EXPECTED_PACKAGE_ENGINES[manifest.name], manifest.name);
    for (const [dependency, version] of internalDependencyEntries(manifest)) {
      assert.equal(version, metadata.packageSet.version, `${manifest.name} ${dependency}`);
    }
  }
});

test("keeps the facade export map on its canonical public roots", () => {
  const facade = packageManifests().find((manifest) => manifest.name === "sytui");

  assert.ok(facade);
  assert.deepEqual(Object.keys(facade.exports), [
    ".",
    "./starter",
    "./ui",
    "./testing",
    "./jsx-runtime",
    "./jsx-dev-runtime",
    "./_internal/host",
    "./_internal/docs",
    "./package.json",
  ]);
  assert.deepEqual(facade.exports["."], {
    types: "./dist/index.d.ts",
    import: "./dist/index.bundle.js",
  });
  assert.deepEqual(facade.exports["./ui"], {
    types: "./dist/ui.d.ts",
    import: "./dist/ui.bundle.js",
  });
  assert.deepEqual(facade.exports["./testing"], {
    types: "./dist/testing.d.ts",
    import: "./dist/testing.bundle.js",
  });
  assert.deepEqual(facade.exports["./jsx-runtime"], {
    types: "./dist/jsx-runtime.d.ts",
    import: "./dist/jsx-runtime.bundle.js",
  });
  assert.deepEqual(facade.exports["./jsx-dev-runtime"], {
    types: "./dist/jsx-dev-runtime.d.ts",
    import: "./dist/jsx-dev-runtime.bundle.js",
  });
  // In-repo test harness only (caller-driven hosted app); not an application entry point.
  assert.deepEqual(facade.exports["./_internal/host"], {
    types: "./dist/host-internal.d.ts",
    import: "./dist/host-internal.bundle.js",
  });
  // Showcase only (every component's doc module); not an application entry point.
  assert.deepEqual(facade.exports["./_internal/docs"], {
    types: "./dist/docs-internal.d.ts",
    import: "./dist/docs-internal.bundle.js",
  });
});

test("documents the current incubation-alpha contract", () => {
  const metadata = readJson(join(PACKAGE_ROOT, "release-metadata.json"));
  const specManifest = readJson(SPEC_MANIFEST);

  assert.deepEqual(metadata.runtimeEvidence, {
    node: {
      versions: ["22.22.1", "22.23.2"],
      required: true,
      workflow: ".forgejo/workflows/ci.yml",
      job: "unicode-contract",
    },
    bun: {
      versions: ["1.3.x"],
      required: true,
      workflow: ".forgejo/workflows/ci.yml",
      job: "cross-platform-runtime",
    },
  });
  assert.deepEqual(metadata.contract, {
    id: specManifest.contractId,
    revision: specManifest.revision,
    manifest: "spec/sytui/manifest.json",
    manifestDigest: specManifest.manifestDigest,
    migrationKey: "contract-major-minor",
  });
  const nativeSliceManifest = readJson(NATIVE_SLICE_MANIFEST);
  assert.deepEqual(metadata.nativeContract, {
    id: nativeSliceManifest.contractId,
    revision: nativeSliceManifest.revision,
    specRevision: nativeSliceManifest.specRevision,
    protocolRevision: nativeSliceManifest.protocolRevision,
    manifest: "spec/sytui/native-slice-manifest.json",
    manifestDigest: nativeSliceManifest.manifestDigest,
    migrationKey: "contract-major-minor",
  });
  assert.equal(metadata.nativeContract.specRevision, metadata.contract.revision);
  const childVtSurfaceManifest = readJson(
    join(REPOSITORY_ROOT, "spec/sytui/child-vt-surface-manifest.json"),
  );
  assert.deepEqual(metadata.childVtSurfaceContract, {
    id: childVtSurfaceManifest.contractId,
    revision: childVtSurfaceManifest.revision,
    manifest: "spec/sytui/child-vt-surface-manifest.json",
    manifestDigest: childVtSurfaceManifest.manifestDigest,
    migrationKey: "contract-major-minor",
  });
  const tailwindContractManifest = readJson(
    join(REPOSITORY_ROOT, "spec/tailwind-compatibility-contract.json"),
  );
  assert.deepEqual(metadata.tailwindContract, {
    id: tailwindContractManifest.contractId,
    revision: tailwindContractManifest.revision,
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: tailwindContractManifest.manifestDigest,
    migrationKey: "contract-major-minor",
  });
  assert.deepEqual(Object.keys(metadata.channels), ["incubation-alpha"]);
  assert.deepEqual(metadata.channels["incubation-alpha"], {
    version: "0.0.0",
    publication: "private-only",
    releaseAuthorization: "not-authorized",
    breakingChanges: "allowed-with-notice",
    deprecation: "document-before-removal",
    migration: "contract-major-minor",
  });
});

test("requires the declared Node evidence cell in standalone CI", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const checkJob = workflowSection(workflow, "check", "unicode-contract");
  assert.match(checkJob, /node-version: "22\.22\.1"\s*$/mu);
  assert.match(checkJob, /unset CARGO_INCREMENTAL CARGO_NET_OFFLINE CARGO_TERM_COLOR/u);
  assert.match(checkJob, /node scripts\/ci\/ci-check-unprivileged\.mjs/u);
  assert.doesNotMatch(checkJob, /CARGO_(?:INCREMENTAL|TERM_COLOR):/u);

  const unicodeJob = workflowSection(workflow, "unicode-contract", "rust");
  assert.match(unicodeJob, /node-version: \["22\.22\.1", "22\.23\.2"\]/u);
  assert.match(unicodeJob, /node-version: \$\{\{ matrix\.node-version \}\}/u);
  assert.match(
    unicodeJob,
    /npm run build --workspace=@sytui\/spec\s+npm run build --workspace=@sytui\/core\s+npm run build --workspace=@sytui\/controllers/u,
  );
  assert.doesNotMatch(unicodeJob, /npm run build:typescript/u);
  assert.match(
    unicodeJob,
    /npm run test:fast --workspace=@sytui\/controllers -- test\/unicode-grapheme-contract\.test\.ts/u,
  );
});

test("pins the Unicode contract job to the minimum Node cell", () => {
  const minimumNodeVersion = NODE_ENGINE.match(/^>=(\d+\.\d+\.\d+) <\d+$/u)?.[1];
  assert.ok(minimumNodeVersion);

  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const unicodeJob = workflowSection(workflow, "unicode-contract", "rust");
  assert.ok(unicodeJob.includes(`node-version: ["${minimumNodeVersion}", "22.23.2"]`));
});

test("requires both runtimes to consume the verified Linux package closure", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const runtime = workflowSection(workflow, "runtime-partitions", "cross-platform-runtime");
  assert.match(runtime, /cell: \[linux-x64-gnu\]/u);
  assert.match(runtime, /runtime: \[node, bun\]/u);
  assert.match(runtime, /SYTUI_PACKAGED_CLOSURE_DIR: dist\/packaged-closure/u);
  assert.match(runtime, /SYTUI_NATIVE_EXPECTED_CELL: \$\{\{ matrix\.cell \}\}/u);
  assert.match(runtime, /needs: \[tier, native-artifact-aggregate\]/u);
  const commands = workflowRunCommands(runtime).join("\n");
  // The PTY smoke example is deferred to Beta (D-03) and not packed in Alpha CI.
  for (const command of [
    "runtime:smoke:${{ matrix.runtime }}",
    "runtime:smoke:packed-slice:${{ matrix.runtime }}",
    "examples/sytui-showcase run pack:install:${{ matrix.runtime }}",
    "examples/sytui-agent-console run pack:install:${{ matrix.runtime }}",
    "${{ matrix.runtime }} packages/sytui/scripts/pack-check.mjs --aggregate-candidate",
  ])
    assert.ok(commands.includes(command), `missing packed consumer: ${command}`);
});

test("keeps native artifact selection and uploads safe across job reruns", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const nativeJob = workflowSection(workflow, "native-artifacts", "native-artifact-aggregate");
  const aggregateJob = workflowSection(workflow, "native-artifact-aggregate", "private-release");
  const pattern = aggregateJob.match(/pattern: (sytui-native-\*)/u)?.[1];
  const aggregateName = aggregateJob.match(/name: (sytui-linux-native)/u)?.[1];
  assert.equal(pattern, "sytui-native-*");
  assert.equal(aggregateName, "sytui-linux-native");
  assert.equal(aggregateName.startsWith(pattern.slice(0, -1)), false);
  assert.match(
    nativeJob,
    /name: sytui-native-\$\{\{ matrix\.cell \}\}[\s\S]*?if-no-files-found: error\s+overwrite: true/u,
  );
  assert.match(
    aggregateJob,
    /name: sytui-linux-native\s+path: packages\/sytui-host-node\/dist\/native\s+if-no-files-found: error\s+overwrite: true/u,
  );
  assert.match(
    aggregateJob,
    /name: sytui-packaged-closure\s+path: dist\/packaged-closure\s+if-no-files-found: error\s+overwrite: true/u,
  );
});

test("keeps required release availability separate from the complete native catalog", () => {
  const config = readJson(NATIVE_CONFIG);
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const nativeJob = workflowSection(workflow, "native-artifacts", "native-artifact-aggregate");
  assert.deepEqual(config.requiredReleaseCells, ["linux-x64-gnu"]);
  assert.deepEqual(workflowMatrixEntries(nativeJob).map(workflowNativeMatrixEntry), [
    { cell: "linux-x64-gnu", target: "x86_64-unknown-linux-gnu", libc: "gnu" },
  ]);
  assert.match(nativeJob, /runs-on: homelab/u);
  assert.match(nativeJob, /SYTUI_NATIVE_CELL: \$\{\{ matrix\.cell \}\}/u);
  assert.match(nativeJob, /CARGO_BUILD_TARGET: \$\{\{ matrix\.target \}\}/u);
});

test("unsets Cargo variables before the native reproducible build", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const nativeJob = workflowSection(workflow, "native-artifacts", "native-artifact-aggregate");
  const buildStart = nativeJob.indexOf(
    "\n      - name: Build native artifact and package closure\n",
  );
  assert.notEqual(buildStart, -1);
  const buildEnd = nativeJob.indexOf(
    "\n      - name: Run GNU producer and GLIBC regressions\n",
    buildStart,
  );
  assert.notEqual(buildEnd, -1);
  const buildStep = nativeJob.slice(buildStart, buildEnd);
  assert.match(buildStep, /\n        shell: bash\n/u);
  const runStart = buildStep.indexOf("\n        run: |\n");
  assert.notEqual(runStart, -1);
  const runScript = buildStep
    .slice(runStart + "\n        run: |\n".length)
    .split("\n")
    .map((line) => {
      assert.match(line, /^ {10}/u);
      return line.slice(10);
    })
    .join("\n");

  assert.match(runScript, /^unset CARGO_INCREMENTAL CARGO_TERM_COLOR\nnpm run build$/u);
  assert.doesNotMatch(buildStep, /^\s+CARGO_(?:INCREMENTAL|TERM_COLOR):/mu);

  const emptyEnvironment = {
    ...process.env,
    CARGO_INCREMENTAL: "",
    CARGO_TERM_COLOR: "",
  };
  const presenceProbe = 'printf \'%s\\n\' "${CARGO_INCREMENTAL+x}" "${CARGO_TERM_COLOR+x}"';
  const beforeUnset = execFileSync("sh", ["-eu", "-c", presenceProbe], {
    env: emptyEnvironment,
    encoding: "utf8",
  });
  assert.equal(beforeUnset, "x\nx\n");

  const afterUnset = execFileSync(
    "sh",
    ["-eu", "-c", runScript.replace("npm run build", presenceProbe)],
    { env: emptyEnvironment, encoding: "utf8" },
  );
  assert.equal(afterUnset, "\n\n");
});

test("does not rebuild or repack the downloaded closure in runtime jobs", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const section = workflowSection(workflow, "runtime-partitions", "cross-platform-runtime");
  assert.match(section, /^    needs: \[tier, native-artifact-aggregate\]$/mu);
  assert.match(section, /name: sytui-linux-native/u);
  assert.match(section, /name: sytui-packaged-closure/u);
  assert.match(section, /SYTUI_SOURCE_REVISION: \$\{\{ github\.sha \}\}/u);
  assert.match(
    section,
    /assertPackagedClosure\("dist\/packaged-closure", \{ expectedSourceRevision: process\.env\.SYTUI_SOURCE_REVISION \}\)/u,
  );
  for (const command of workflowRunCommands(section)) {
    assert.doesNotMatch(
      command,
      /\bnpm(?:\s+--prefix\s+\S+)?\s+(?:run\s+(?:build\S*|pack:closure)|pack\b)/u,
    );
  }
});

test("disables persisted checkout credentials for the aggregate release gate", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const aggregateJob = workflowSection(workflow, "native-artifact-aggregate", "private-release");
  assert.match(
    aggregateJob,
    /- name: Check out source\s+uses: https:\/\/github\.com\/actions\/checkout@[0-9a-f]{40}\s+with:\s+persist-credentials: false/u,
  );
});
test("scans executable imports without matching generated source text", () => {
  const directory = mkdtempSync(join(tmpdir(), "sytui-import-scan-"));
  try {
    const sourceDirectory = join(directory, "src");
    mkdirSync(sourceDirectory);
    writeFileSync(
      join(sourceDirectory, "fixture.ts"),
      [
        'const generatedStatic = `import { ignored } from "@sytui/testing"`;',
        'const generatedDynamic = "import(\\"@sytui/testing\\")";',
        'import { runtime } from "@sytui/core";',
        'const lazy = import("@sytui/controllers");',
        "void generatedStatic; void generatedDynamic; void runtime; void lazy;",
      ].join("\n"),
    );

    assert.deepEqual(
      sourcePackageImports(
        directory,
        ["@sytui/testing", "@sytui/core", "@sytui/controllers"],
        "fixture",
      ),
      new Set(["@sytui/core", "@sytui/controllers"]),
    );
    assert.throws(
      () =>
        assertRuntimeDependencyDeclarations(
          new Map([
            ["fixture", { directory, manifest: { name: "fixture", dependencies: {} } }],
            [
              "@sytui/controllers",
              { directory, manifest: { name: "@sytui/controllers", dependencies: {} } },
            ],
          ]),
        ),
      /fixture imports @sytui\/controllers without a runtime dependency/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test("keeps runtime dependency declarations aligned with package source", () =>
  assertRuntimeDependencyDeclarations(packageEntries()));

test("keeps workspace manifests, lockfile entries, and package links synchronized", () =>
  assertWorkspaceManifestLockfile());

test("rejects a missing release package from the packed inventory", () => {
  const entries = packageEntries(EXPECTED_PACKAGE_NAMES);
  entries.delete("@sytui/core");
  entries.set("@sytui/unknown", { directory: "unused", manifest: { name: "@sytui/unknown" } });
  assert.throws(
    () => assertPackageInventory(EXPECTED_PACKAGE_NAMES, entries),
    /missing extraction package manifest for @sytui\/core/u,
  );
});

test("rejects an unknown workspace package link", () => {
  const lockfile = readJson(join(REPOSITORY_ROOT, "package-lock.json"));
  lockfile.packages["node_modules/@example/unknown"] = {
    resolved: "examples/sytui-showcase",
    link: true,
  };
  assert.throws(
    () => assertWorkspaceManifestLockfile({ lockfile }),
    /stale internal package link: @example\/unknown/u,
  );
});

test("rejects an unexpected package before deriving the release subset", () => {
  const directory = mkdtempSync(join(tmpdir(), "sytui-package-discovery-"));
  try {
    for (const name of EXPECTED_WORKSPACE_PACKAGE_NAMES) {
      const packageDirectory = join(directory, name.replace("@sytui/", "sytui-"));
      mkdirSync(packageDirectory);
      writeFileSync(
        join(packageDirectory, "package.json"),
        `${JSON.stringify({ name, private: name === "@sytui/react" })}\n`,
      );
    }
    const unexpectedDirectory = join(directory, "extra");
    mkdirSync(unexpectedDirectory);
    writeFileSync(
      join(unexpectedDirectory, "package.json"),
      `${JSON.stringify({ name: "@sytui/extra", private: true })}\n`,
    );
    assert.throws(() => packageManifests(directory), /workspace package set must be canonical/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("keeps public export and declared archive paths unique and safe", () =>
  assertExportAndArchivePaths());

test("runs the packed graph and rejects duplicate archive paths", () => assertPackedGraph());

test("preserves release metadata in the packed manifest without publishing it", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sytui-metadata-pack-"));
  const cache = mkdtempSync(join(tmpdir(), "sytui-metadata-cache-"));
  try {
    const records = JSON.parse(
      execFileSync(
        NPM_COMMAND,
        [
          "pack",
          "--ignore-scripts",
          "--pack-destination",
          workspace,
          "--cache",
          cache,
          "--json",
          "--loglevel=error",
        ],
        {
          cwd: PACKAGE_ROOT,
          encoding: "utf8",
        },
      ),
    );
    const filename = records[0]?.filename;
    assert.equal(typeof filename, "string");
    const tarball = join(workspace, filename);
    const packedManifest = readJsonFromTar(tarball, "package/package.json");
    const sourceManifest = readJson(join(PACKAGE_ROOT, "package.json"));
    const packedFiles = listTar(tarball);

    assert.equal(packedManifest.private, true);
    assert.equal(packedManifest.version, "0.0.0");
    assert.deepEqual(packedManifest.engines, sourceManifest.engines);
    assert.equal(sourceManifest.files.includes("STABILITY.md"), true);
    assert.equal(packedFiles.includes("package/STABILITY.md"), true);
    for (const documentation of [
      "docs/api.md",
      "docs/product-guide.md",
      "docs/migration-guide.md",
      "docs/quickstart.md",
    ]) {
      assert.equal(
        packedFiles.includes(`package/${documentation}`),
        true,
        `packed package must include ${documentation}`,
      );
    }
    assert.equal(
      packedFiles.includes("package/release-metadata.json"),
      false,
      "repository-only release metadata must not be advertised as a package asset",
    );
  } finally {
    rmSync(workspace, { force: true, recursive: true });
    rmSync(cache, { force: true, recursive: true });
  }
});

function readJsonFromTar(tarball, path) {
  return JSON.parse(execFileSync(TAR_COMMAND, ["-xOf", tarball, path], { encoding: "utf8" }));
}

function listTar(tarball) {
  return execFileSync(TAR_COMMAND, ["-tf", tarball], { encoding: "utf8" })
    .split(/\r?\n/u)
    .filter(Boolean);
}

function workflowSection(workflow, job, nextJob) {
  const start = workflow.indexOf(`\n  ${job}:\n`);
  assert.notEqual(start, -1, `${job} job is missing`);
  const end =
    nextJob === undefined ? workflow.length : workflow.indexOf(`\n  ${nextJob}:\n`, start);
  assert.notEqual(end, -1, `${nextJob} job is missing after ${job}`);
  return workflow.slice(start, end);
}

function workflowRunCommands(section) {
  const lines = section.split(/\r?\n/u);
  const commands = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const match = line.match(/^(\s+)run:\s*(.*?)\s*$/u);
    if (match === null) continue;
    const indentation = match[1].length;
    const value = match[2];
    if (!/^[>|][+-]?\d?$/u.test(value)) {
      commands.push(value);
      continue;
    }
    const block = [];
    while (index + 1 < lines.length) {
      const next = lines[index + 1];
      if (next.trim() !== "" && next.match(/^\s*/u)[0].length <= indentation) break;
      index += 1;
      block.push(next);
    }
    commands.push(block.join("\n"));
  }
  return commands;
}

function workflowMatrixEntries(section) {
  const matrix = section.match(/      matrix:\n        include:\n([\s\S]*?)    steps:/u)?.[1];
  assert.ok(matrix, "workflow matrix is missing");
  return matrix.split(/(?=^          - cell:)/mu).filter((entry) => entry.trim().length > 0);
}

function workflowMatrixField(entry, field) {
  const value = entry.match(new RegExp(`^\\s+(?:-\\s+)?${field}: (.+)$`, "mu"))?.[1];
  assert.equal(typeof value, "string", `musl matrix field is missing: ${field}`);
  return value;
}

function workflowOptionalMatrixField(entry, field) {
  return entry.match(new RegExp(`^\\s+(?:-\\s+)?${field}: (.+)$`, "mu"))?.[1];
}

function workflowNativeMatrixEntry(entry) {
  return {
    cell: workflowMatrixField(entry, "cell"),
    target: workflowMatrixField(entry, "target"),
    libc: workflowOptionalMatrixField(entry, "libc") ?? null,
  };
}
