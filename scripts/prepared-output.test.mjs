import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { assertPreparedOutputs, recordPreparedOutputs } from "./prepared-output.mjs";

const PACKAGE_TEST_RUNNER = fileURLToPath(
  new URL("./run-prepared-package-tests.mjs", import.meta.url),
);

function write(root, path, contents) {
  const target = join(root, path);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, contents);
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sytui-prepared-output-"));
  const initialized = spawnSync("git", ["init", "--quiet"], { cwd: root });
  if (initialized.error !== undefined || initialized.status !== 0) {
    throw new Error("prepared output fixture could not initialize Git", {
      cause: initialized.error,
    });
  }
  for (const [path, contents] of [
    [".gitignore", "node_modules/\ndist/\n"],
    ["package.json", "{}\n"],
    ["package-lock.json", "{}\n"],
    ["Cargo.toml", "[workspace]\n"],
    ["Cargo.lock", "version = 4\n"],
    ["release-toolchain.json", "{}\n"],
    ["rust-toolchain.toml", '[toolchain]\nchannel = "stable"\n'],
    ["tsconfig.base.json", "{}\n"],
    ["tsconfig.json", "{}\n"],
    ["node_modules/typescript/package.json", '{"version":"1.0.0"}\n'],
    ["node_modules/typescript/lib/tsc.js", "compiler\n"],
    ["packages/demo/package.json", '{"name":"demo"}\n'],
    ["packages/demo/src/view.tsx", "export const View = () => <div />;\n"],
    ["packages/demo/dist/view.js", 'export const View = () => jsx("div");\n'],
    [
      "packages/sytui-host-node/package.json",
      '{"name":"@sytui/host-node","native":{"artifact":"dist/native/sytui-napi.node"}}\n',
    ],
    ["packages/sytui-host-node/dist/index.js", "export {};\n"],
    ["packages/sytui-host-node/dist/native/sytui-napi.node", "native artifact\n"],
    ["packages/sytui-host-node/dist/native/provenance.json", "{}\n"],
    ["crates/engine/src/lib.rs", "pub fn run() {}\n"],
    ["scripts/build-packages.mjs", "build\n"],
    ["spec/sytui/manifest.json", "{}\n"],
  ]) {
    write(root, path, contents);
  }
  return root;
}

test("prepared outputs bind build inputs, toolchain, and emitted package artifacts", () => {
  const root = fixture();
  try {
    recordPreparedOutputs(root);
    assert.doesNotThrow(() => assertPreparedOutputs(root));

    for (const path of [
      "packages/demo/src/view.tsx",
      "crates/engine/src/lib.rs",
      "spec/sytui/manifest.json",
      "scripts/build-packages.mjs",
      "rust-toolchain.toml",
      "release-toolchain.json",
      "node_modules/typescript/lib/tsc.js",
      "packages/demo/dist/view.js",
      "packages/sytui-host-node/dist/native/sytui-napi.node",
      "packages/sytui-host-node/dist/native/provenance.json",
    ]) {
      const file = join(root, path);
      writeFileSync(file, `${path} changed\n`);
      assert.throws(() => assertPreparedOutputs(root), /prepared package outputs are stale/u, path);
      recordPreparedOutputs(root);
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("prepared outputs fail closed when the marker or a package build is missing", () => {
  const root = fixture();
  try {
    assert.throws(() => assertPreparedOutputs(root), /prepared output marker is missing/u);
    recordPreparedOutputs(root);
    rmSync(join(root, "packages/demo/dist/view.js"));
    assert.throws(() => assertPreparedOutputs(root), /prepared package outputs are stale/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("standalone package tests keep running their package build", () => {
  const packageRoot = mkdtempSync(join(tmpdir(), "sytui-standalone-package-test-"));
  try {
    write(
      packageRoot,
      "package.json",
      JSON.stringify({
        name: "standalone-fixture",
        scripts: {
          build: "node -e \"require('node:fs').writeFileSync('build-ran.txt', 'yes')\"",
        },
      }),
    );
    const environment = { ...process.env };
    delete environment.SYTUI_USE_PREPARED_OUTPUTS;
    const result = spawnSync(process.execPath, [PACKAGE_TEST_RUNNER], {
      cwd: packageRoot,
      env: environment,
      encoding: "utf8",
    });
    assert.equal(result.error, undefined, result.stderr);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(packageRoot, "build-ran.txt"), "utf8"), "yes");
  } finally {
    rmSync(packageRoot, { force: true, recursive: true });
  }
});
