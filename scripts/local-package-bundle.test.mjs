import assert from "node:assert/strict";
import { execFile } from "node:child_process";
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
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  parseArguments,
  runConsumerSmoke,
  runLocalPackageBundle,
} from "./local-package-bundle.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const NAMES = Object.freeze(["@sytui/host-node", "sytui"]);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sytui-local-package-bundle-test-"));
  const outputRoot = mkdtempSync(join(tmpdir(), "sytui-local-package-bundle-output-"));
  const entries = new Map();
  const manifests = {
    "@sytui/host-node": {
      name: "@sytui/host-node",
      version: "0.0.0",
      dependencies: {},
    },
    sytui: {
      name: "sytui",
      version: "0.0.0",
      dependencies: { "@sytui/host-node": "0.0.0" },
    },
  };
  for (const [name, manifest] of Object.entries(manifests)) {
    const directory = join(root, name === "sytui" ? "sytui" : "sytui-host-node");
    mkdirSync(directory, { recursive: true });
    const path = join(directory, "package.json");
    writeFileSync(path, `${JSON.stringify(manifest)}\n`);
    entries.set(name, { directory, path, manifest });
  }
  return { root, outputRoot, entries };
}

function options(fixtureValue, outputDirectory, overrides = {}) {
  return {
    root: fixtureValue.root,
    outputDirectory,
    nodeVersion: "22.23.2",
    names: NAMES,
    entries: fixtureValue.entries,
    verifyNative: () => {},
    assertBuilt: () => {},
    pack(entry, destination) {
      const filename =
        entry.manifest.name === "sytui" ? "sytui-0.0.0.tgz" : "sytui-host-node-0.0.0.tgz";
      const archive = join(destination, filename);
      writeFileSync(archive, entry.manifest.name);
      return archive;
    },
    validateArchive: () => {},
    smoke: () => {},
    ...overrides,
  };
}

function smokeFixture() {
  const root = mkdtempSync(join(tmpdir(), "sytui-local-package-smoke-test-"));
  const outputRoot = mkdtempSync(join(tmpdir(), "sytui-local-package-smoke-output-"));
  const names = ["@sytui/host-node", "@sytui/testing", "@sytui/ui", "sytui"];
  const entries = new Map();
  for (const name of names) {
    const directoryName = name === "sytui" ? "sytui" : `sytui-${name.slice("@sytui/".length)}`;
    const directory = join(root, directoryName);
    const path = join(directory, "package.json");
    const exports =
      name === "sytui"
        ? {
            ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
            "./ui": { types: "./dist/ui.d.ts", import: "./dist/ui.js" },
            "./package.json": "./package.json",
          }
        : {
            ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
            "./package.json": "./package.json",
          };
    const manifest = {
      name,
      version: "0.0.0",
      private: true,
      type: "module",
      files: ["dist"],
      main: "./dist/index.js",
      types: "./dist/index.d.ts",
      exports,
    };
    mkdirSync(join(directory, "dist"), { recursive: true });
    writeFileSync(path, `${JSON.stringify(manifest)}\n`);
    writeFileSync(join(directory, "dist/index.js"), "export const ready = true;\n");
    writeFileSync(join(directory, "dist/index.d.ts"), "export declare const ready: true;\n");
    if (name === "sytui") {
      writeFileSync(join(directory, "dist/ui.js"), "export const ui = true;\n");
      writeFileSync(join(directory, "dist/ui.d.ts"), "export declare const ui: true;\n");
    }
    entries.set(name, { directory, path, manifest });
  }
  return { root, outputRoot, entries, names };
}

function childBundleSource(moduleUrl, fixtureRoot, outputDirectory) {
  return `import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { runLocalPackageBundle } from ${JSON.stringify(moduleUrl)};
const root = ${JSON.stringify(fixtureRoot)};
const names = ["@sytui/host-node", "sytui"];
const entries = new Map(names.map((name) => {
  const directory = join(root, name === "sytui" ? "sytui" : "sytui-host-node");
  return [name, { directory, path: join(directory, "package.json"), manifest: JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) }];
}));
runLocalPackageBundle({
  root,
  outputDirectory: ${JSON.stringify(outputDirectory)},
  nodeVersion: "22.23.2",
  names,
  entries,
  verifyNative: () => {},
  assertBuilt: () => {},
  pack(entry, destination) {
    const filename = entry.manifest.name === "sytui" ? "sytui-0.0.0.tgz" : "sytui-host-node-0.0.0.tgz";
    const archive = join(destination, filename);
    writeFileSync(archive, entry.manifest.name);
    return archive;
  },
  validateArchive: () => {},
  smoke: () => {},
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
      "sytui-0.0.0.tgz",
      "sytui-host-node-0.0.0.tgz",
    ]);
    assert.equal(JSON.parse(readFileSync(join(output, "manifest.json"))).packages.length, 2);
    assert.equal(readdirSync(value.entries.get("sytui").directory).length, 1);
  } finally {
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
  }
});

void test("isolates concurrent bundle destinations", async () => {
  const value = fixture();
  const moduleUrl = pathToFileURL(join(repositoryRoot, "scripts/local-package-bundle.mjs")).href;
  const outputs = [join(value.outputRoot, "bundle-one"), join(value.outputRoot, "bundle-two")];
  try {
    await Promise.all(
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
        "sytui-0.0.0.tgz",
        "sytui-host-node-0.0.0.tgz",
      ]);
    }
  } finally {
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
  }
});

void test("runs a hermetic Node 22 consumer against the packed archives", () => {
  const value = smokeFixture();
  const output = join(value.outputRoot, "bundle");
  try {
    runLocalPackageBundle({
      root: value.root,
      outputDirectory: output,
      nodeVersion: "22.23.2",
      names: value.names,
      entries: value.entries,
      verifyNative: () => {},
      npm: { command: "npm", args: [] },
      validateArchive: () => {},
      smoke: runConsumerSmoke,
    });
    assert.ok(existsSync(join(output, "manifest.json")));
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
      /local package bundle requires a verified native artifact; run npm run build and retry/u,
    );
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
          }),
        ),
      /local package bundle output became unavailable or already exists/u,
    );
    assert.equal(readFileSync(join(output, "keep.txt"), "utf8"), "keep");
  } finally {
    rmSync(value.root, { force: true, recursive: true });
    rmSync(value.outputRoot, { force: true, recursive: true });
  }
});

void test("parses one explicit output and documents the command", () => {
  assert.deepEqual(parseArguments(["--", "./bundle"]), { outputDirectory: "./bundle" });
  assert.deepEqual(parseArguments(["--help"]), { help: true });
  assert.throws(() => parseArguments([]), /local package bundle requires one output directory/u);
  assert.throws(
    () => parseArguments(["./one", "./two"]),
    /local package bundle requires one output directory/u,
  );
  const packageManifest = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"));
  assert.equal(packageManifest.scripts["bundle:local"], "node scripts/local-package-bundle.mjs");
});
