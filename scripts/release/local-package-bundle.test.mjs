import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  parseArguments,
  publishBundle,
  runConsumerSmoke,
  runLocalPackageBundle,
} from "./local-package-bundle.mjs";
import {
  assertPackagedClosure,
  packEntry,
  PACKAGED_CLOSURE_SCHEMA_VERSION,
} from "./packaged-closure.mjs";
import { mainPackageContent } from "./npm-stage.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const NAMES = Object.freeze(["@synthryn/sytui"]);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sytui-local-package-bundle-test-"));
  const outputRoot = mkdtempSync(join(tmpdir(), "sytui-local-package-bundle-output-"));
  const entries = new Map();
  const manifests = {
    "@synthryn/sytui": {
      name: "@synthryn/sytui",
      version: "0.0.0",
      dependencies: {},
    },
  };
  for (const [name, manifest] of Object.entries(manifests)) {
    const directory = join(root, name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "package.json"), `${JSON.stringify(manifest)}\n`);
    entries.set(name, { directory, manifest });
  }
  return { root, outputRoot, entries };
}

function options(fixtureValue, outputDirectory, overrides = {}) {
  return {
    root: fixtureValue.root,
    outputDirectory,
    nodeVersion: "22.23.2",
    sourceRevisionReader: () => "a".repeat(40),
    names: NAMES,
    entries: fixtureValue.entries,
    verifyNative: () => {},
    assertBuilt: () => {},
    pack(entry, destination) {
      const filename = "sytui-0.0.0.tgz";
      const archive = join(destination, filename);
      writeFileSync(archive, entry.manifest.name);
      return archive;
    },
    validateArchive: () => {},
    smoke: () => {},
    validateClosure: () => {},
    publish(staging, destination) {
      mkdirSync(destination);
      cpSync(staging, destination, { recursive: true });
    },
    ...overrides,
  };
}

function smokeFixture() {
  const root = mkdtempSync(join(tmpdir(), "sytui-local-package-smoke-test-"));
  const outputRoot = mkdtempSync(join(tmpdir(), "sytui-local-package-smoke-output-"));
  const names = ["@synthryn/sytui"];
  const entries = new Map();
  for (const name of names) {
    const directory = join(root, name);
    const manifest = {
      name,
      version: "0.0.0",
      private: true,
      type: "module",
      files: ["dist"],
      main: "./dist/index.bundle.js",
      types: "./dist/index.d.ts",
      exports: {
        ".": { types: "./dist/index.d.ts", import: "./dist/index.bundle.js" },
        "./testing": { types: "./dist/testing.d.ts", import: "./dist/testing.js" },
        "./package.json": "./package.json",
      },
    };
    mkdirSync(join(directory, "dist"), { recursive: true });
    writeFileSync(join(directory, "package.json"), `${JSON.stringify(manifest)}\n`);
    writeFileSync(join(directory, "dist/index.bundle.js"), "export const ready = true;\n");
    writeFileSync(join(directory, "dist/index.d.ts"), "export declare const ready: true;\n");
    writeFileSync(join(directory, "dist/testing.js"), "export const testing = true;\n");
    writeFileSync(join(directory, "dist/testing.d.ts"), "export declare const testing: true;\n");
    entries.set(name, { directory, manifest });
  }
  return { root, outputRoot, entries, names };
}

function childBundleSource(moduleUrl, fixtureRoot, outputDirectory) {
  return `import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { runLocalPackageBundle } from ${JSON.stringify(moduleUrl)};
const root = ${JSON.stringify(fixtureRoot)};
const names = ["@synthryn/sytui"];
const entries = new Map(names.map((name) => {
  const directory = join(root, name);
  return [name, { directory, manifest: JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) }];
}));
runLocalPackageBundle({
  root,
  outputDirectory: ${JSON.stringify(outputDirectory)},
  nodeVersion: "22.23.2",
  sourceRevisionReader: () => "c".repeat(40),
  names,
  entries,
  verifyNative: () => {},
  assertBuilt: () => {},
  pack(entry, destination) {
    const filename = "sytui-0.0.0.tgz";
    const archive = join(destination, filename);
    writeFileSync(archive, entry.manifest.name);
    return archive;
  },
  validateArchive: () => {},
  smoke: () => {},
  validateClosure: () => {},
});
`;
}

void test("materializes an exact version-consistent bundle without touching package outputs", () => {
  const value = fixture();
  try {
    const output = join(value.outputRoot, "bundle");
    const result = runLocalPackageBundle(options(value, output));
    assert.equal(result.directory, output);
    assert.deepEqual(readdirSync(output).toSorted(), [
      "manifest.json",
      "manifest.json.sha256",
      "packages",
      "showcase",
    ]);
    assert.deepEqual(readdirSync(join(output, "packages")).toSorted(), ["sytui-0.0.0.tgz"]);
    assert.equal(JSON.parse(readFileSync(join(output, "manifest.json"))).packages.length, 1);
    assert.equal(readdirSync(value.entries.get("@synthryn/sytui").directory).length, 1);
  } finally {
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
  }
});

// Waits for every child, so the fixture is never removed under one that is still running.
async function settleBundleChildren(children) {
  const outcomes = await Promise.allSettled(children);
  const failures = outcomes.flatMap((outcome) =>
    outcome.status === "rejected" ? [outcome.reason] : [],
  );
  if (failures.length > 0) throw new AggregateError(failures, "Concurrent bundle children failed");
}

void test("isolates concurrent bundle destinations", async () => {
  const value = fixture();
  const moduleUrl = pathToFileURL(
    join(repositoryRoot, "scripts/release/local-package-bundle.mjs"),
  ).href;
  const outputs = [join(value.outputRoot, "bundle-one"), join(value.outputRoot, "bundle-two")];
  try {
    await settleBundleChildren(
      outputs.map(async (output) => {
        await execFileAsync(
          process.execPath,
          ["--input-type=module", "-e", childBundleSource(moduleUrl, value.root, output)],
          { cwd: repositoryRoot },
        );
      }),
    );
    for (const output of outputs) {
      assert.deepEqual(readdirSync(output).toSorted(), [
        "manifest.json",
        "manifest.json.sha256",
        "packages",
        "showcase",
      ]);
      assert.deepEqual(readdirSync(join(output, "packages")).toSorted(), ["sytui-0.0.0.tgz"]);
    }
  } finally {
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
  }
});

void test("a consumer installs and imports the packed bundle offline", () => {
  const value = smokeFixture();
  const output = join(value.outputRoot, "bundle");
  try {
    runLocalPackageBundle({
      root: value.root,
      outputDirectory: output,
      nodeVersion: "22.23.2",
      sourceRevisionReader: () => "b".repeat(40),
      names: value.names,
      entries: value.entries,
      verifyNative: () => {},
      npm: { command: "npm", args: [] },
      validateArchive: () => {},
      smoke: runConsumerSmoke,
    });
    assert.ok(existsSync(join(output, "manifest.json")));
    const manifest = JSON.parse(readFileSync(join(output, "manifest.json"), "utf8"));
    assert.deepEqual(Object.keys(manifest).toSorted(), [
      "packages",
      "schemaVersion",
      "showcase",
      "sourceRevision",
    ]);
    assert.equal(manifest.schemaVersion, PACKAGED_CLOSURE_SCHEMA_VERSION);
    assert.deepEqual(manifest.showcase, []);
  } finally {
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
  }
});

void test("the bundle holds what the published package ships, the starter's files among them", async () => {
  const value = smokeFixture();
  const output = join(value.outputRoot, "bundle");
  const { directory, manifest } = value.entries.get("@synthryn/sytui");
  // What gets packed is what the published package's `files` lists.
  manifest.files = JSON.parse(
    readFileSync(join(repositoryRoot, "packages/sytui/package.json"), "utf8"),
  ).files;
  writeFileSync(join(directory, "package.json"), `${JSON.stringify(manifest)}\n`);
  try {
    runLocalPackageBundle(
      options(value, output, {
        names: value.names,
        entries: value.entries,
        content: await mainPackageContent(),
        pack: packEntry,
      }),
    );
    const { stdout } = await execFileAsync("tar", [
      "-tzf",
      join(output, "packages/synthryn-sytui-0.0.0.tgz"),
    ]);
    const files = new Set(stdout.split("\n"));
    for (const file of [
      "package/examples/logs/app.tsx",
      "package/skills/sytui/AGENTS.md",
      "package/docs/getting-started.md",
      "package/llms.txt",
    ]) {
      assert.ok(files.has(file), file);
    }
  } finally {
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
  }
});

void test("publishes by moving the validated staging directory into place", () => {
  const value = fixture();
  const output = join(value.outputRoot, "bundle");
  try {
    runLocalPackageBundle(options(value, output, { publish: publishBundle }));
    assert.equal(readFileSync(join(output, "packages/sytui-0.0.0.tgz"), "utf8"), "@synthryn/sytui");
    assert.equal(
      readdirSync(value.outputRoot).some((name) => name.startsWith(".bundle.tmp-")),
      false,
    );
  } finally {
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
  }
});

void test("fails closed with a stable native-artifact remedy", () => {
  const value = fixture();
  const output = join(value.outputRoot, "bundle");
  try {
    assert.throws(
      () =>
        runLocalPackageBundle(
          options(value, output, {
            verifyNative: () => {
              throw new Error("fixture has no native artifact");
            },
          }),
        ),
      /local package bundle requires a verified native artifact; run pnpm run build and retry/u,
    );
    assert.equal(existsSync(output), false);
  } finally {
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
  }
});

void test("rejects unsupported Node versions", () => {
  const value = fixture();
  const output = join(value.outputRoot, "bundle");
  try {
    for (const nodeVersion of ["22.0.0", "22.22.0", "23.0.0", "24.14.1"]) {
      assert.throws(
        () => runLocalPackageBundle(options(value, output, { nodeVersion })),
        /local package bundle requires Node\.js >=22.22.1 <23/u,
      );
    }
    assert.equal(existsSync(output), false);
  } finally {
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
  }
});

void test("rejects an existing caller-owned destination", () => {
  const value = fixture();
  const output = join(value.outputRoot, "bundle");
  mkdirSync(output);
  writeFileSync(join(output, "keep.txt"), "keep");
  try {
    assert.throws(
      () => runLocalPackageBundle(options(value, output)),
      /local package bundle output already exists as a directory/u,
    );
    assert.equal(readFileSync(join(output, "keep.txt"), "utf8"), "keep");
  } finally {
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
  }
});

void test("rejects a checkout output and preserves a destination created during publish", () => {
  const value = fixture();
  const inCheckout = join(value.root, "bundle");
  const output = join(value.outputRoot, "bundle");
  try {
    assert.throws(
      () => runLocalPackageBundle(options(value, inCheckout)),
      /local package bundle output must be outside the checkout/u,
    );
    assert.throws(
      () =>
        runLocalPackageBundle(
          options(value, output, {
            smoke: () => {
              mkdirSync(output);
              writeFileSync(join(output, "keep.txt"), "keep");
            },
            publish: publishBundle,
          }),
        ),
      /already exists/u,
    );
    assert.equal(readFileSync(join(output, "keep.txt"), "utf8"), "keep");
  } finally {
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
  }
});

void test("does not replace an empty destination created during publish", () => {
  const value = fixture();
  const output = join(value.outputRoot, "bundle");
  try {
    assert.throws(
      () =>
        runLocalPackageBundle(
          options(value, output, {
            publish(staging, destination) {
              mkdirSync(destination);
              publishBundle(staging, destination);
            },
          }),
        ),
      /already exists/u,
    );
    assert.deepEqual(readdirSync(output), []);
  } finally {
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
  }
});

void test("rejects a valid-byte archive ABA during semantic validation before publishing", () => {
  const value = smokeFixture();
  // Keep this archive cold so tar remains the semantic-validation mutation barrier.
  writeFileSync(
    join(value.entries.get("@synthryn/sytui").directory, "dist/mutation-boundary.json"),
    JSON.stringify({ boundary: "archive-aba" }),
  );
  const output = join(value.outputRoot, "aba-bundle");
  const toolDirectory = mkdtempSync(join(tmpdir(), "sytui-aba-tar-"));
  const tarPath = join(toolDirectory, "tar");
  const markerPath = join(toolDirectory, "mutated");
  writeFileSync(
    tarPath,
    `#!/bin/sh
if [ ! -e "$SYTUI_TEST_TAR_MARKER" ]; then
  : > "$SYTUI_TEST_TAR_MARKER"
  cp "$SYTUI_TEST_TAR_ARCHIVE" "$SYTUI_TEST_TAR_ARCHIVE.swap"
  printf 'altered while validating\\n' > "$SYTUI_TEST_TAR_ARCHIVE"
  mv "$SYTUI_TEST_TAR_ARCHIVE.swap" "$SYTUI_TEST_TAR_ARCHIVE"
fi
/usr/bin/tar "$@"
status=$?
if [ -e "$SYTUI_TEST_TAR_MARKER" ]; then
  printf 'altered before secure publishing\\n' > "$SYTUI_TEST_TAR_ARCHIVE"
fi
exit "$status"
`,
    { mode: 0o755 },
  );
  const originalPath = process.env.PATH;
  let publishCalled = false;
  try {
    process.env.PATH = `${toolDirectory}${delimiter}${originalPath ?? ""}`;
    assert.throws(
      () =>
        runLocalPackageBundle({
          root: repositoryRoot,
          outputDirectory: output,
          nodeVersion: "22.23.2",
          sourceRevisionReader: () => "d".repeat(40),
          names: value.names,
          entries: value.entries,
          verifyNative: () => {},
          assertBuilt: () => {},
          pack: packEntry,
          validateArchive: () => {},
          smoke: () => {},
          validateClosure(staging, optionsValue) {
            const archiveEntry = optionsValue.expectedInventory.entries.find(
              (entry) =>
                entry.kind === "file" && entry.path === "packages/synthryn-sytui-0.0.0.tgz",
            );
            assert.ok(archiveEntry);
            const archive = join(staging, archiveEntry.path);
            const previousArchive = process.env.SYTUI_TEST_TAR_ARCHIVE;
            const previousMarker = process.env.SYTUI_TEST_TAR_MARKER;
            process.env.SYTUI_TEST_TAR_ARCHIVE = archive;
            process.env.SYTUI_TEST_TAR_MARKER = markerPath;
            try {
              return assertPackagedClosure(staging, {
                expectedSourceRevision: "d".repeat(40),
                expectedInventory: optionsValue.expectedInventory,
              });
            } finally {
              if (previousArchive === undefined) delete process.env.SYTUI_TEST_TAR_ARCHIVE;
              else process.env.SYTUI_TEST_TAR_ARCHIVE = previousArchive;
              if (previousMarker === undefined) delete process.env.SYTUI_TEST_TAR_MARKER;
              else process.env.SYTUI_TEST_TAR_MARKER = previousMarker;
            }
          },
          publish() {
            publishCalled = true;
          },
        }),
      /identity changed|bytes changed/u,
    );
    assert.equal(publishCalled, false);
  } finally {
    process.env.PATH = originalPath;
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
    rmSync(toolDirectory, { force: true, recursive: true });
  }
});

function assertSemanticMutationRejected(target) {
  const value = smokeFixture();
  // Each fault needs a cold digest, independent of earlier validations in this process.
  writeFileSync(
    join(value.entries.get("@synthryn/sytui").directory, "dist/mutation-boundary.json"),
    JSON.stringify({ boundary: target }),
  );
  const output = join(value.outputRoot, `same-inode-${target}`);
  const toolDirectory = mkdtempSync(join(tmpdir(), "sytui-snapshot-tar-"));
  const tarPath = join(toolDirectory, "tar");
  const markerPath = join(toolDirectory, "mutated");
  writeFileSync(
    tarPath,
    `#!/bin/sh
if [ ! -e "$SYTUI_TEST_TAR_MARKER" ]; then
  : > "$SYTUI_TEST_TAR_MARKER"
  cp "$SYTUI_TEST_TAR_TARGET" "$SYTUI_TEST_TAR_TARGET.valid"
  printf 'altered while validating\\n' > "$SYTUI_TEST_TAR_TARGET"
  cat "$SYTUI_TEST_TAR_TARGET.valid" > "$SYTUI_TEST_TAR_TARGET"
  rm "$SYTUI_TEST_TAR_TARGET.valid"
fi
/usr/bin/tar "$@"
status=$?
printf 'altered before secure publishing\\n' > "$SYTUI_TEST_TAR_TARGET"
exit "$status"
`,
    { mode: 0o755 },
  );
  const originalPath = process.env.PATH;
  let publishCalled = false;
  try {
    process.env.PATH = `${toolDirectory}${delimiter}${originalPath ?? ""}`;
    assert.throws(
      () =>
        runLocalPackageBundle({
          root: repositoryRoot,
          outputDirectory: output,
          nodeVersion: "22.23.2",
          sourceRevisionReader: () => "e".repeat(40),
          names: value.names,
          entries: value.entries,
          verifyNative: () => {},
          assertBuilt: () => {},
          pack: packEntry,
          validateArchive: () => {},
          smoke: () => {},
          validateClosure(staging, optionsValue) {
            const archive = optionsValue.expectedInventory.entries.find(
              (entry) =>
                entry.kind === "file" && entry.path === "packages/synthryn-sytui-0.0.0.tgz",
            );
            assert.ok(archive);
            const targetPath = target === "archive" ? archive.path : target;
            const previousTarget = process.env.SYTUI_TEST_TAR_TARGET;
            const previousMarker = process.env.SYTUI_TEST_TAR_MARKER;
            process.env.SYTUI_TEST_TAR_TARGET = join(staging, targetPath);
            process.env.SYTUI_TEST_TAR_MARKER = markerPath;
            try {
              assertPackagedClosure(staging, {
                expectedSourceRevision: "e".repeat(40),
                expectedInventory: optionsValue.expectedInventory,
              });
            } finally {
              if (previousTarget === undefined) delete process.env.SYTUI_TEST_TAR_TARGET;
              else process.env.SYTUI_TEST_TAR_TARGET = previousTarget;
              if (previousMarker === undefined) delete process.env.SYTUI_TEST_TAR_MARKER;
              else process.env.SYTUI_TEST_TAR_MARKER = previousMarker;
            }
          },
          publish() {
            publishCalled = true;
          },
        }),
      /identity changed|bytes changed/u,
    );
    assert.equal(publishCalled, false);
  } finally {
    process.env.PATH = originalPath;
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
    rmSync(toolDirectory, { force: true, recursive: true });
  }
}

for (const target of ["manifest.json", "manifest.json.sha256", "archive"]) {
  void test(`rejects same-inode ${target} writes before publishing`, () => {
    assertSemanticMutationRejected(target);
  });
}

void test("parses one explicit output directory", () => {
  assert.deepEqual(parseArguments(["--", "./bundle"]), {
    outputDirectory: "./bundle",
  });
  assert.deepEqual(parseArguments(["--help"]), { help: true });
  assert.throws(() => parseArguments([]), /local package bundle requires one output directory/u);
  assert.throws(
    () => parseArguments(["./one", "./two"]),
    /local package bundle requires one output directory/u,
  );
});
