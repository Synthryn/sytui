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
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parseSync, Visitor } from "oxc-parser";
import {
  assertPackageInventory,
  assertRuntimeDependencyGraph,
  packageEntries,
  publicExportSubpaths,
  publicExportTargets,
  readPackedArchiveEntries,
} from "../scripts/pack-smoke-support.mjs";
import { assertPackageLock } from "../../../scripts/release/release-package-contract.mjs";
import { tierSteps } from "../../../scripts/check/check-tiers.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_ROOT = resolve(PACKAGE_ROOT, "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const CI_WORKFLOW = join(REPOSITORY_ROOT, ".github/workflows/ci.yml");
const PUBLISH_WORKFLOWS = ["release.yml", "nightly.yml"].map((file) =>
  join(REPOSITORY_ROOT, ".github/workflows", file),
);
const ROOT_MANIFEST = join(REPOSITORY_ROOT, "package.json");
const NATIVE_CONFIG = join(REPOSITORY_ROOT, "packages/sytui/native-artifacts.json");
const SPEC_MANIFEST = join(REPOSITORY_ROOT, "spec/sytui/manifest.json");
const NATIVE_SLICE_MANIFEST = join(REPOSITORY_ROOT, "spec/sytui/native-slice-manifest.json");
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const NODE_ENGINE = ">=22.22.1 <23 || >=24.15.0 <25 || >=26.0.0 <27";
const BUN_ENGINE = ">=1.3 <2";
const EXPECTED_PACKAGE_NAMES = Object.freeze(["@synthryn/sytui"]);

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function packageManifests(packagesRoot = PACKAGES_ROOT) {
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
    EXPECTED_PACKAGE_NAMES.toSorted((left, right) => left.localeCompare(right)),
    "workspace package set must be canonical",
  );
  return discovered.map(({ manifest }) => manifest);
}

function workspaceManifests() {
  return [
    ...readdirSync(PACKAGES_ROOT, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() && existsSync(join(PACKAGES_ROOT, entry.name, "package.json")),
      )
      .map((entry) => join(PACKAGES_ROOT, entry.name)),
    join(REPOSITORY_ROOT, "showcase"),
  ]
    .map((directory) =>
      Object.freeze({
        directory,
        manifest: readJson(join(directory, "package.json")),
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

function assertWorkspaceManifestLockfile({
  root = REPOSITORY_ROOT,
  rootManifest = readJson(ROOT_MANIFEST),
  manifests = workspaceManifests(),
} = {}) {
  const names = manifests.map(({ manifest }) => manifest.name);
  assert.equal(new Set(names).size, names.length, "workspace package names must be unique");
  const entries = manifests.filter(({ manifest }) => manifest.name === "@synthryn/sytui");
  assertPackageLock(root, rootManifest, manifests, entries);
}

function duplicateArchiveListing() {
  return readPackedArchiveEntries("unused.tgz", "@synthryn/sytui", {}, (_command, args) =>
    args[0] === "-tf"
      ? "package/dist/index.js\npackage/dist/index.js\n"
      : "-rw-r--r-- user/group 1 2026-01-01 package/dist/index.js\n-rw-r--r-- user/group 1 2026-01-01 package/dist/index.js\n",
  );
}

test("keeps the private package set on one release metadata contract", () => {
  const metadata = readJson(join(PACKAGE_ROOT, "release-metadata.json"));
  const manifests = packageManifests();

  assert.equal(metadata.schemaVersion, 1);
  assert.equal(metadata.currentChannel, "prod");
  assert.deepEqual(metadata.packageSet.packageNames, EXPECTED_PACKAGE_NAMES);
  assert.equal(
    metadata.packageSet.version,
    readJson(join(REPOSITORY_ROOT, "package.json")).version,
  );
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
    assert.deepEqual(manifest.engines, { node: NODE_ENGINE, bun: BUN_ENGINE }, manifest.name);
    for (const [dependency, version] of internalDependencyEntries(manifest)) {
      assert.equal(version, metadata.packageSet.version, `${manifest.name} ${dependency}`);
    }
  }
});

test("keeps the facade export map on its canonical public roots", () => {
  const facade = packageManifests().find((manifest) => manifest.name === "@synthryn/sytui");

  assert.ok(facade);
  assert.deepEqual(Object.keys(facade.exports), [
    ".",
    "./starter",
    "./testing",
    "./jsx-runtime",
    "./jsx-dev-runtime",
    "./package.json",
  ]);
  assert.deepEqual(facade.exports["."], {
    types: "./dist/index.d.ts",
    import: "./dist/index.bundle.js",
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
  assert.equal(facade.exports["./_internal/docs"], undefined);
});

test("documents the current prod contract", () => {
  const metadata = readJson(join(PACKAGE_ROOT, "release-metadata.json"));
  const specManifest = readJson(SPEC_MANIFEST);

  assert.deepEqual(metadata.runtimeEvidence, {
    node: {
      versions: ["22.22.1"],
      required: true,
      workflow: ".github/workflows/ci.yml",
      job: "full",
    },
    bun: {
      versions: ["1.3.x"],
      required: true,
      workflow: ".github/workflows/ci.yml",
      job: "full",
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
  assert.deepEqual(Object.keys(metadata.channels), ["prod"]);
  assert.deepEqual(metadata.channels.prod, {
    version: metadata.packageSet.version,
    publication: "npm-public",
    releaseAuthorization: "version-tag",
    breakingChanges: "allowed-with-notice",
    deprecation: "document-before-removal",
    migration: "contract-major-minor",
  });
});

test("requires the declared Node evidence cell in standalone CI", () => {
  const full = workflowSection(readFileSync(CI_WORKFLOW, "utf8"), "full", "docs-site");
  assert.match(full, /uses: \.\/\.github\/actions\/setup\n      - name:/u, "default Node version");
  assert.match(
    readFileSync(join(REPOSITORY_ROOT, ".github/actions/setup/action.yml"), "utf8"),
    /node-version:\n    description: .*\n    default: "22\.22\.1"/u,
  );
  assert.match(full, /pnpm run "check:\$TIER"/u);
});

test("runs both runtimes' packed consumers in the declared CI job", () => {
  const full = workflowSection(readFileSync(CI_WORKFLOW, "utf8"), "full", "docs-site");
  assert.match(
    full,
    /if: matrix\.shard == 'runtime-bun'\n +run: npm install --global bun@1\.3\.\d+\n/u,
  );
  assert.match(full, /- \{ tier: heavy, shard: runtime-bun, /u);
  const heavy = tierSteps("heavy").map(({ id }) => id);
  for (const runtime of ["node", "bun"]) {
    for (const consumer of ["host", "slice", "showcase"]) {
      assert.ok(heavy.includes(`runtime-${consumer}-${runtime}`), `${consumer} ${runtime}`);
    }
  }
});

test("builds every required release cell before publishing downloaded packages", () => {
  const config = readJson(NATIVE_CONFIG);
  assert.deepEqual(config.requiredReleaseCells, ["linux-x64-gnu"]);
  for (const path of PUBLISH_WORKFLOWS) {
    const workflow = readFileSync(path, "utf8");
    const native = workflowSection(workflow, "native", "publish");
    for (const cell of config.requiredReleaseCells) {
      assert.ok(native.includes(`- { cell: ${cell}, `), `${path}: ${cell}`);
    }
    assert.match(native, /name: npm-\$\{\{ matrix\.cell \}\}[\s\S]*?if-no-files-found: error/u);
    const publish = workflowSection(
      workflow,
      "publish",
      path.endsWith("release.yml") ? "release" : undefined,
    );
    assert.match(publish, /pattern: npm-\*\n +path: dist\/npm\n +merge-multiple: true/u);
    assert.doesNotMatch(workflowRunCommands(publish).join("\n"), /pnpm run build(?!:typescript)/u);
  }
});

test("builds release natives reproducibly without inherited Cargo variables", () => {
  const [release] = PUBLISH_WORKFLOWS;
  const native = workflowSection(readFileSync(release, "utf8"), "native", "publish");
  assert.match(
    native,
    /SOURCE_DATE_EPOCH: "0"\n +SYTUI_NATIVE_VERIFY_REPRODUCIBLE: "1"\n +run: bash scripts\/ci\/hermetic\.sh pnpm run build\n/u,
  );
  const scrubbed = execFileSync(
    "bash",
    [
      join(REPOSITORY_ROOT, "scripts/ci/hermetic.sh"),
      "sh",
      "-c",
      'printf \'%s\\n\' "${CARGO_INCREMENTAL+x}" "${CARGO_TERM_COLOR+x}" "$SOURCE_DATE_EPOCH"',
    ],
    {
      env: { ...process.env, CARGO_INCREMENTAL: "", CARGO_TERM_COLOR: "", SOURCE_DATE_EPOCH: "0" },
      encoding: "utf8",
    },
  );
  assert.equal(scrubbed, "\n\n0\n");
});

test("never persists checkout credentials in a workflow", () => {
  const directory = join(REPOSITORY_ROOT, ".github/workflows");
  for (const file of readdirSync(directory)) {
    const source = readFileSync(join(directory, file), "utf8");
    const checkouts = source.match(/uses: actions\/checkout@/gu)?.length ?? 0;
    assert.ok(checkouts > 0, file);
    assert.equal(source.match(/persist-credentials: false/gu)?.length, checkouts, file);
  }
});

test("scans executable imports without matching generated source text", () => {
  const directory = mkdtempSync(join(tmpdir(), "sytui-import-scan-"));
  try {
    const sourceDirectory = join(directory, "src");
    mkdirSync(sourceDirectory);
    writeFileSync(
      join(sourceDirectory, "fixture.ts"),
      [
        'const generatedStatic = `import { ignored } from "./support/conformance/index.ts"`;',
        'const generatedDynamic = "import(\\"tailwindcss\\")";',
        'import { runtime } from "react-stately";',
        'const lazy = import("postcss");',
        "void generatedStatic; void generatedDynamic; void runtime; void lazy;",
      ].join("\n"),
    );

    assert.deepEqual(
      sourcePackageImports(directory, ["tailwindcss", "react-stately", "postcss"], "fixture"),
      new Set(["react-stately", "postcss"]),
    );
    assert.throws(
      () =>
        assertRuntimeDependencyDeclarations(
          new Map([["fixture", { directory, manifest: { name: "fixture", dependencies: {} } }]]),
        ),
      /fixture imports react-stately without a runtime dependency/u,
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
  entries.delete("@synthryn/sytui");
  entries.set("@sytui/unknown", {
    directory: "unused",
    manifest: { name: "@sytui/unknown" },
  });
  assert.throws(
    () => assertPackageInventory(EXPECTED_PACKAGE_NAMES, entries),
    /missing extraction package manifest for @synthryn\/sytui/u,
  );
});

test("rejects a repointed workspace package link", () => {
  const directory = mkdtempSync(join(tmpdir(), "sytui-lockfile-"));
  try {
    const lockfile = readFileSync(join(REPOSITORY_ROOT, "pnpm-lock.yaml"), "utf8");
    assert.ok(lockfile.includes("version: link:../packages/sytui"));
    writeFileSync(
      join(directory, "pnpm-lock.yaml"),
      lockfile.replace("version: link:../packages/sytui", "version: link:../unknown-showcase"),
    );
    const manifests = workspaceManifests().map(({ directory: source, manifest }) => ({
      directory: join(directory, relative(REPOSITORY_ROOT, source)),
      manifest,
    }));
    assert.throws(
      () => assertWorkspaceManifestLockfile({ root: directory, manifests }),
      /internal link target is stale/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("rejects an unexpected package before deriving the release subset", () => {
  const directory = mkdtempSync(join(tmpdir(), "sytui-package-discovery-"));
  try {
    for (const name of EXPECTED_PACKAGE_NAMES) {
      const packageDirectory = join(directory, name.replace("@synthryn/", ""));
      mkdirSync(packageDirectory);
      writeFileSync(
        join(packageDirectory, "package.json"),
        `${JSON.stringify({ name, private: true })}\n`,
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

test("keeps public export and declared archive paths unique and safe", () => {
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
});

test("runs the packed graph and rejects duplicate archive paths", () => {
  const entries = packageEntries();
  assertPackageInventory(EXPECTED_PACKAGE_NAMES, entries);
  assertRuntimeDependencyGraph(EXPECTED_PACKAGE_NAMES, entries);
  assert.throws(duplicateArchiveListing, /duplicate entry/u);
});

test("preserves release metadata in the packed manifest without publishing it", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sytui-metadata-pack-"));
  const cache = mkdtempSync(join(tmpdir(), "sytui-metadata-cache-"));
  try {
    // npm 10 reports an array, npm 12 an object keyed by package name.
    const records = Object.values(
      JSON.parse(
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
            env: { ...process.env, COREPACK_ENABLE_STRICT: "0" },
          },
        ),
      ),
    );
    const filename = records[0]?.filename;
    assert.equal(typeof filename, "string");
    const tarball = join(workspace, filename);
    const packedManifest = readJsonFromTar(tarball, "package/package.json");
    const sourceManifest = readJson(join(PACKAGE_ROOT, "package.json"));
    const packedFiles = listTar(tarball);

    assert.equal(packedManifest.private, true);
    assert.equal(packedManifest.version, sourceManifest.version);
    assert.deepEqual(packedManifest.engines, sourceManifest.engines);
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
