import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import {
  assertPreparedOutputs,
  capturePreparedInputs,
  recordPreparedOutputs,
} from "./prepared-output.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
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
  const compilerPackage = `@typescript/typescript-${process.platform}-${process.arch}`;
  const compilerPath = `node_modules/${compilerPackage}/lib/${process.platform === "win32" ? "tsc.exe" : "tsc"}`;
  for (const [path, contents] of [
    [".gitignore", "packages/demo/src/debug/probe.ts\n"],
    ["package.json", "{}\n"],
    ["package-lock.json", "{}\n"],
    ["Cargo.toml", "[workspace]\n"],
    ["Cargo.lock", "version = 4\n"],
    ["release-toolchain.json", "{}\n"],
    ["rust-toolchain.toml", '[toolchain]\nchannel = "stable"\n'],
    ["tsconfig.base.json", "{}\n"],
    ["tsconfig.json", "{}\n"],
    ["tsconfig.sytui.json", "{}\n"],
    ["node_modules/typescript/package.json", '{"version":"1.0.0"}\n'],
    ["node_modules/typescript/lib/tsc.js", "compiler\n"],
    ["node_modules/@types/node/package.json", '{"name":"@types/node"}\n'],
    ["node_modules/@types/node/index.d.ts", "declare const process: unknown;\n"],
    ["node_modules/@types/react/package.json", '{"name":"@types/react"}\n'],
    ["node_modules/@types/react/index.d.ts", "export type ReactNode = unknown;\n"],
    ["node_modules/csstype/package.json", '{"name":"csstype"}\n'],
    ["node_modules/csstype/index.d.ts", "export type Properties = unknown;\n"],
    ["node_modules/undici-types/package.json", '{"name":"undici-types"}\n'],
    ["node_modules/undici-types/index.d.ts", "export type Dispatcher = unknown;\n"],
    [
      `node_modules/${compilerPackage}/package.json`,
      JSON.stringify({
        name: compilerPackage,
        exports: { "./package.json": "./package.json" },
      }),
    ],
    [compilerPath, "compiler executable\n"],
    ["packages/demo/package.json", '{"name":"demo"}\n'],
    ["packages/demo/src/view.tsx", "export const View = () => <div />;\n"],
    ["packages/demo/src/debug/probe.ts", "export const probe = true;\n"],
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
  const ignoredSource = spawnSync(
    "git",
    ["check-ignore", "-q", "packages/demo/src/debug/probe.ts"],
    { cwd: root },
  );
  assert.equal(ignoredSource.status, 0, ignoredSource.stderr?.toString());
  return root;
}

test("prepared outputs bind build inputs, toolchain, and emitted package artifacts", () => {
  const root = fixture();
  try {
    const beforeBuild = capturePreparedInputs(root);
    const nodePath = realpathSync(process.execPath);
    const nodeMetadata = lstatSync(nodePath);
    assert.equal(
      beforeBuild.toolchain.nodeSha256,
      `${nodeMetadata.mode & 0o777}:${createHash("sha256")
        .update(readFileSync(nodePath))
        .digest("hex")}`,
    );
    recordPreparedOutputs(root, beforeBuild);
    assert.doesNotThrow(() => assertPreparedOutputs(root));

    for (const path of [
      "packages/demo/src/view.tsx",
      "packages/demo/src/debug/probe.ts",
      "crates/engine/src/lib.rs",
      "spec/sytui/manifest.json",
      "scripts/build-packages.mjs",
      "rust-toolchain.toml",
      "release-toolchain.json",
      "node_modules/typescript/lib/tsc.js",
      `node_modules/@typescript/typescript-${process.platform}-${process.arch}/lib/${process.platform === "win32" ? "tsc.exe" : "tsc"}`,
      "node_modules/@types/node/index.d.ts",
      "node_modules/csstype/index.d.ts",
      "node_modules/undici-types/index.d.ts",
      "packages/demo/dist/view.js",
      "packages/sytui-host-node/dist/native/sytui-napi.node",
      "packages/sytui-host-node/dist/native/provenance.json",
    ]) {
      const file = join(root, path);
      writeFileSync(file, `${path} changed\n`);
      assert.throws(() => assertPreparedOutputs(root), /prepared package outputs are stale/u, path);
      recordPreparedOutputs(root, capturePreparedInputs(root));
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("workspace toolchain identity resolves the TypeScript platform executable and declarations", () => {
  const state = capturePreparedInputs(REPOSITORY_ROOT);
  const require = createRequire(join(REPOSITORY_ROOT, "package.json"));
  const compilerManifest = require.resolve(
    `@typescript/typescript-${process.platform}-${process.arch}/package.json`,
  );
  const compilerPath = realpathSync(
    join(dirname(compilerManifest), "lib", process.platform === "win32" ? "tsc.exe" : "tsc"),
  );
  assert.equal(state.toolchain.compiler.path, compilerPath);
  assert.match(state.toolchain.compiler.sha256, /^\d+:[a-f0-9]{64}$/u);
  assert.match(state.toolchain.nodeSha256, /^\d+:[a-f0-9]{64}$/u);
  assert.deepEqual(
    state.toolchain.declarations.map(({ name }) => name),
    ["@types", "csstype", "undici-types"],
  );
});

test("prepared outputs fail closed when the marker or a package build is missing", () => {
  const root = fixture();
  try {
    assert.throws(() => assertPreparedOutputs(root), /prepared output marker is missing/u);
    recordPreparedOutputs(root, capturePreparedInputs(root));
    rmSync(join(root, "packages/demo/dist/view.js"));
    assert.throws(() => assertPreparedOutputs(root), /prepared package outputs are stale/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("workspace dist growth during a clean build is tracked as output, not input", () => {
  const root = fixture();
  try {
    const beforeBuild = capturePreparedInputs(root);
    writeFileSync(join(root, "packages/demo/dist/generated.js"), "export {};\n");
    recordPreparedOutputs(root, beforeBuild);
    assert.doesNotThrow(() => assertPreparedOutputs(root));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("prepared outputs cannot certify source changes made during the build", () => {
  const root = fixture();
  try {
    const beforeBuild = capturePreparedInputs(root);
    writeFileSync(join(root, "packages/demo/src/view.tsx"), "export const View = () => null;\n");
    assert.throws(
      () => recordPreparedOutputs(root, beforeBuild),
      /prepared build inputs or toolchain changed during build/u,
    );
    assert.throws(() => assertPreparedOutputs(root), /prepared output marker is missing/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("starter import root tests verify prepared outputs before skipping package builds", () => {
  const source = readFileSync(
    join(REPOSITORY_ROOT, "packages/sytui/test/starter-import.test.mjs"),
    "utf8",
  );
  const preparedBranch = source.indexOf('if (process.env[PREPARED_OUTPUTS_ENV] === "1")');
  const verification = source.indexOf("assertPreparedOutputs(repositoryRoot)", preparedBranch);
  const buildLoop = source.indexOf(
    "for (const packageDirectory of localRuntimePackages)",
    preparedBranch,
  );
  assert.notEqual(preparedBranch, -1);
  assert.ok(verification > preparedBranch && verification < buildLoop);
  assert.ok(buildLoop > preparedBranch);
  const buildFunctionEnd = source.indexOf("\n}\n\nfunction createFreshBuildPromise", buildLoop);
  assert.ok(buildFunctionEnd > buildLoop);
  const buildCommands = source.slice(buildLoop, buildFunctionEnd);
  assert.equal((buildCommands.match(/"run",/gu) ?? []).length, 1);
  assert.equal((buildCommands.match(/"build",/gu) ?? []).length, 1);
});

test("root builds fingerprint inputs before building and record outputs afterward", () => {
  const source = readFileSync(join(REPOSITORY_ROOT, "scripts/build-packages.mjs"), "utf8");
  const capture = source.indexOf("const preparedInputs = capturePreparedInputs(ROOT)");
  const packages = source.indexOf("buildPackages();", capture);
  const styles = source.indexOf("buildStyleBundle();", packages);
  const record = source.indexOf("recordPreparedOutputs(ROOT, preparedInputs)", styles);
  assert.ok(capture >= 0 && capture < packages);
  assert.ok(packages < styles && styles < record);
});

test("root prepared tests verify package identity before and after the assertions", () => {
  const source = readFileSync(
    join(REPOSITORY_ROOT, "scripts/run-prepared-package-tests.mjs"),
    "utf8",
  );
  const rootRunner = source.indexOf("function runRootTests()");
  const beforeTests = source.indexOf("assertPreparedOutputs(ROOT)", rootRunner);
  const tests = source.indexOf('runNpm(["run", "test"]', beforeTests);
  const afterTests = source.indexOf("assertPreparedOutputs(ROOT)", tests);
  assert.ok(rootRunner >= 0 && rootRunner < beforeTests);
  assert.ok(beforeTests < tests && tests < afterTests);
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
