import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  lstatSync,
  readdirSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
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
import { registerBuildPackageTests } from "../build/build-packages.test.mjs";

registerBuildPackageTests();

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PACKAGE_TEST_RUNNER = fileURLToPath(
  new URL("./run-prepared-package-tests.mjs", import.meta.url),
);
const repositoryRequire = createRequire(join(REPOSITORY_ROOT, "package.json"));
const COMPILER_PACKAGE = `@typescript/typescript-${process.platform}-${process.arch}`;

function write(root, path, contents) {
  const target = join(root, path);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, contents);
}

function copyFixtureDependency(source, destination) {
  cpSync(realpathSync(source), destination, { recursive: true });
}

function fixture(parent = tmpdir()) {
  const root = mkdtempSync(join(parent, "sytui-prepared-output-"));
  const initialized = spawnSync("git", ["init", "--quiet"], { cwd: root });
  if (initialized.error !== undefined || initialized.status !== 0) {
    throw new Error("prepared output fixture could not initialize Git", {
      cause: initialized.error,
    });
  }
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
    ["node_modules/@types/node/package.json", '{"name":"@types/node"}\n'],
    ["node_modules/@types/node/index.d.ts", "declare const process: unknown;\n"],
    ["node_modules/@types/react/package.json", '{"name":"@types/react"}\n'],
    ["node_modules/@types/react/index.d.ts", "export type ReactNode = unknown;\n"],
    ["node_modules/csstype/package.json", '{"name":"csstype"}\n'],
    ["node_modules/csstype/index.d.ts", "export type Properties = unknown;\n"],
    ["node_modules/undici-types/package.json", '{"name":"undici-types"}\n'],
    ["node_modules/undici-types/index.d.ts", "export type Dispatcher = unknown;\n"],
    [
      "packages/demo/package.json",
      '{"name":"demo","scripts":{"build":"tsc -p tsconfig.build.json"}}\n',
    ],
    [
      "packages/demo/tsconfig.build.json",
      '{"compilerOptions":{"outDir":"dist","rootDir":"src"},"include":["src/**/*.ts","src/**/*.tsx","src/**/.*.ts"]}\n',
    ],
    ["packages/demo/src/view.tsx", "export const View = () => <div />;\n"],
    ["packages/demo/src/debug/probe.ts", "export const probe = true;\n"],
    ["packages/demo/dist/view.js", 'export const View = () => jsx("div");\n'],
    [
      "packages/sytui/package.json",
      '{"name":"sytui","scripts":{"build":"npm run build:typescript && npm run build:native","build:typescript":"tsc -p tsconfig.build.json"},"native":{"artifact":"dist/native/sytui-napi.node"}}\n',
    ],
    [
      "packages/sytui/tsconfig.build.json",
      '{"compilerOptions":{"outDir":"dist","rootDir":"src"},"include":["src/**/*.ts"]}\n',
    ],
    ["packages/sytui/src/host/index.ts", "export {};\n"],
    ["packages/sytui/dist/index.js", "export {};\n"],
    ["packages/sytui/dist/native/sytui-napi.node", "native artifact\n"],
    [
      "packages/sytui/dist/native/manifest.json",
      '{"built":{"artifact":{"path":"dist/native/sytui-napi.node"}}}\n',
    ],
    ["packages/sytui/dist/native/provenance.json", "{}\n"],
    ["crates/engine/src/lib.rs", "pub fn run() {}\n"],
    ["scripts/build/build-packages.mjs", "build\n"],
    ["spec/sytui/manifest.json", "{}\n"],
  ]) {
    write(root, path, contents);
  }
  for (const name of ["typescript", COMPILER_PACKAGE]) {
    copyFixtureDependency(
      dirname(repositoryRequire.resolve(`${name}/package.json`)),
      join(root, "node_modules", name),
    );
  }
  write(root, "node_modules/typescript/lib/tsc.js", "compiler\n");
  const ignoredSource = spawnSync(
    "git",
    ["check-ignore", "-q", "packages/demo/src/debug/probe.ts"],
    { cwd: root },
  );
  assert.equal(ignoredSource.status, 0, ignoredSource.stderr?.toString());
  return root;
}

void test("fixture dependency copies do not retain source symlinks", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-prepared-symlink-"));
  const shared = join(root, "shared-typescript");
  const linked = join(root, "linked-typescript");
  const copied = join(root, "fixture", "node_modules", "typescript");
  try {
    write(shared, "lib/tsc.js", "shared compiler\n");
    symlinkSync(shared, linked, process.platform === "win32" ? "junction" : "dir");
    mkdirSync(join(copied, ".."), { recursive: true });

    copyFixtureDependency(linked, copied);
    write(copied, "lib/tsc.js", "fixture compiler\n");

    assert.equal(readFileSync(join(shared, "lib", "tsc.js"), "utf8"), "shared compiler\n");
    assert.equal(readFileSync(join(copied, "lib", "tsc.js"), "utf8"), "fixture compiler\n");
    assert.equal(lstatSync(copied).isSymbolicLink(), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("prepared outputs bind build inputs, toolchain, and emitted package artifacts", () => {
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
      "scripts/build/build-packages.mjs",
      "rust-toolchain.toml",
      "release-toolchain.json",
      "node_modules/typescript/lib/tsc.js",
      `node_modules/@typescript/typescript-${process.platform}-${process.arch}/lib/${process.platform === "win32" ? "tsc.exe" : "tsc"}`,
      "node_modules/@types/node/index.d.ts",
      "node_modules/csstype/index.d.ts",
      "node_modules/undici-types/index.d.ts",
      "packages/demo/dist/view.js",
      "packages/sytui/dist/native/sytui-napi.node",
      "packages/sytui/dist/native/provenance.json",
    ]) {
      const file = join(root, path);
      const original = readFileSync(file);
      writeFileSync(file, Buffer.concat([original, Buffer.from("\n// build input changed\n")]));
      assert.throws(() => assertPreparedOutputs(root), /prepared package outputs are stale/u, path);
      writeFileSync(file, original);
      assert.doesNotThrow(() => assertPreparedOutputs(root));
    }

    // A test that runs a Python helper leaves bytecode beside it; that is not a build input.
    mkdirSync(join(root, "packages/demo/src/__pycache__"));
    writeFileSync(join(root, "packages/demo/src/__pycache__/helper.cpython-312.pyc"), "bytecode");
    assert.doesNotThrow(() => assertPreparedOutputs(root));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("prepared outputs select the built platform artifact and reject paths outside native output", () => {
  const root = fixture();
  const manifestPath = "packages/sytui/dist/native/manifest.json";
  const artifact = "dist/native/sytui-napi-linux-x64-gnu.node";
  try {
    rmSync(join(root, "packages/sytui/dist/native/sytui-napi.node"));
    write(root, `packages/sytui/${artifact}`, "Linux artifact\n");
    write(root, manifestPath, JSON.stringify({ built: { artifact: { path: artifact } } }));
    recordPreparedOutputs(root, capturePreparedInputs(root));
    assert.doesNotThrow(() => assertPreparedOutputs(root));
    for (const path of [
      undefined,
      "/outside.node",
      "../outside.node",
      "dist/index.js",
      "dist/native",
    ]) {
      write(root, manifestPath, JSON.stringify({ built: { artifact: { path } } }));
      assert.throws(
        () => recordPreparedOutputs(root, capturePreparedInputs(root)),
        /native artifact path is invalid/u,
      );
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("prepared outputs ignore npm workspace invocation flags but bind npm files", () => {
  const root = fixture();
  const previousExec = process.env.npm_execpath;
  const previousAgent = process.env.npm_config_user_agent;
  const npmPath = join(root, "node_modules/npm/bin/npm-cli.js");
  try {
    write(root, "node_modules/npm/package.json", '{"name":"npm","version":"10.9.8"}\n');
    write(root, "node_modules/npm/bin/npm-cli.js", "export {};\n");
    process.env.npm_execpath = npmPath;
    process.env.npm_config_user_agent = "npm/10.9.8 workspaces/false";
    recordPreparedOutputs(root, capturePreparedInputs(root));
    process.env.npm_config_user_agent = "npm/10.9.8 workspaces/true";
    assert.doesNotThrow(() => assertPreparedOutputs(root));
    writeFileSync(npmPath, "export const changed = true;\n");
    assert.throws(() => assertPreparedOutputs(root), /prepared package outputs are stale/u);
    writeFileSync(npmPath, "export {};\n");
    write(root, "node_modules/npm/package.json", '{"name":"npm","version":"10.9.9"}\n');
    assert.throws(() => assertPreparedOutputs(root), /prepared package outputs are stale/u);
  } finally {
    if (previousExec === undefined) delete process.env.npm_execpath;
    else process.env.npm_execpath = previousExec;
    if (previousAgent === undefined) delete process.env.npm_config_user_agent;
    else process.env.npm_config_user_agent = previousAgent;
    rmSync(root, { force: true, recursive: true });
  }
});

const PROVIDER_MANIFEST = {
  name: "@fixture/provider",
  exports: {
    ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
    "./package.json": "./package.json",
  },
  scripts: { build: "tsc -p tsconfig.build.json" },
};
const WORKSPACE_BUILD_CONFIG = JSON.stringify({
  compilerOptions: { module: "Node16", moduleResolution: "Node16", outDir: "dist", rootDir: "src" },
  include: ["src/**/*.ts"],
});

/** Two workspace packages where the consumer imports the provider's published declarations. */
function workspaceFixture(parent) {
  const root = fixture(parent);
  write(root, "packages/provider/package.json", `${JSON.stringify(PROVIDER_MANIFEST)}\n`);
  write(root, "packages/provider/tsconfig.build.json", WORKSPACE_BUILD_CONFIG);
  write(root, "packages/provider/src/index.ts", "export const provided: number = 1;\n");
  write(
    root,
    "packages/consumer/package.json",
    '{"name":"@fixture/consumer","scripts":{"build":"tsc -p tsconfig.build.json"}}\n',
  );
  write(root, "packages/consumer/tsconfig.build.json", WORKSPACE_BUILD_CONFIG);
  write(
    root,
    "packages/consumer/src/index.ts",
    'import { provided } from "@fixture/provider";\nexport const total: number = provided + 1;\n',
  );
  mkdirSync(join(root, "node_modules/@fixture"), { recursive: true });
  symlinkSync("../../packages/provider", join(root, "node_modules/@fixture/provider"));
  return root;
}

function emitProviderDeclarations(root) {
  write(root, "packages/provider/dist/index.d.ts", "export declare const provided: number;\n");
  write(root, "packages/provider/dist/index.js", "export const provided = 1;\n");
  write(root, "packages/consumer/dist/index.js", "export const total = 2;\n");
}

void test("workspace imports resolve to source so ancestor declarations cannot change input identity", () => {
  const outer = mkdtempSync(join(tmpdir(), "sytui-prepared-ancestor-"));
  try {
    write(
      outer,
      "node_modules/@fixture/provider/package.json",
      `${JSON.stringify(PROVIDER_MANIFEST)}\n`,
    );
    write(
      outer,
      "node_modules/@fixture/provider/dist/index.d.ts",
      "export declare const provided: string;\n",
    );
    const root = workspaceFixture(outer);
    const beforeBuild = capturePreparedInputs(root);
    emitProviderDeclarations(root);
    recordPreparedOutputs(root, beforeBuild);
    assert.equal(capturePreparedInputs(root).inputsSha256, beforeBuild.inputsSha256);

    write(
      outer,
      "node_modules/@fixture/provider/dist/index.d.ts",
      "export declare const provided: bigint;\n",
    );
    assert.equal(capturePreparedInputs(root).inputsSha256, beforeBuild.inputsSha256);
    assert.doesNotThrow(() => assertPreparedOutputs(root));

    const source = join(root, "packages/provider/src/index.ts");
    writeFileSync(source, "export const provided: number = 2;\n");
    assert.throws(() => assertPreparedOutputs(root), /prepared package outputs are stale/u);
    assert.deepEqual(
      readdirSync(join(root, "packages/consumer")).filter((name) =>
        name.includes("prepared-inputs"),
      ),
      [],
      "the temporary enumeration configuration is removed",
    );
  } finally {
    rmSync(outer, { force: true, recursive: true });
  }
});

void test("unsupported or ambiguous workspace exports fail input enumeration explicitly", () => {
  for (const [label, edit, message] of [
    [
      "declaration outside dist",
      (root) =>
        write(
          root,
          "packages/provider/package.json",
          JSON.stringify({
            ...PROVIDER_MANIFEST,
            exports: { ".": { types: "./types/index.d.ts" } },
          }),
        ),
      /no unambiguous source: @fixture\/provider \./u,
    ],
    [
      "wildcard subpath",
      (root) =>
        write(
          root,
          "packages/provider/package.json",
          JSON.stringify({ ...PROVIDER_MANIFEST, exports: { "./*": { types: "./dist/*.d.ts" } } }),
        ),
      /no unambiguous source: @fixture\/provider \.\/\*/u,
    ],
    [
      "declaration without authored source",
      (root) => rmSync(join(root, "packages/provider/src/index.ts")),
      /no unambiguous source: @fixture\/provider \./u,
    ],
    [
      "duplicate package name",
      (root) =>
        write(
          root,
          "packages/consumer/package.json",
          JSON.stringify({
            ...PROVIDER_MANIFEST,
            scripts: { build: "tsc -p tsconfig.build.json" },
          }),
        ),
      /ambiguous: @fixture\/provider/u,
    ],
  ]) {
    const root = workspaceFixture();
    try {
      edit(root);
      assert.throws(() => capturePreparedInputs(root), message, label);
      assert.deepEqual(
        readdirSync(join(root, "packages/consumer")).filter((name) =>
          name.includes("prepared-inputs"),
        ),
        [],
        label,
      );
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  }
});

void test("prepared outputs bind compiler-included ignored basenames on change, addition, and deletion", () => {
  const root = fixture();
  try {
    for (const path of ["packages/demo/src/dist/probe.ts", "packages/demo/src/.env-helper.ts"]) {
      recordPreparedOutputs(root, capturePreparedInputs(root));
      write(root, path, "export const probe = true;\n");
      const compiler = join(
        root,
        "node_modules",
        COMPILER_PACKAGE,
        "lib",
        process.platform === "win32" ? "tsc.exe" : "tsc",
      );
      const inventory = spawnSync(
        compiler,
        ["-p", "packages/demo/tsconfig.build.json", "--listFilesOnly"],
        { cwd: root, encoding: "utf8" },
      );
      assert.equal(inventory.status, 0, `${inventory.stdout}\n${inventory.stderr}`);
      assert.ok(inventory.stdout.includes(join(root, path)), path);
      assert.throws(
        () => assertPreparedOutputs(root),
        /prepared package outputs are stale/u,
        `added ${path}`,
      );
      recordPreparedOutputs(root, capturePreparedInputs(root));
      write(root, path, "export const probe = false;\n");
      assert.throws(
        () => assertPreparedOutputs(root),
        /prepared package outputs are stale/u,
        `changed ${path}`,
      );
      recordPreparedOutputs(root, capturePreparedInputs(root));
      rmSync(join(root, path));
      assert.throws(
        () => assertPreparedOutputs(root),
        /prepared package outputs are stale/u,
        `deleted ${path}`,
      );
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("workspace toolchain identity resolves the TypeScript platform executable and declarations", () => {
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

void test("prepared outputs fail closed when the marker or a package build is missing", () => {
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

void test("workspace dist growth during a clean build is tracked as output, not input", () => {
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

void test("prepared outputs cannot certify source changes made during the build", () => {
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

void test("starter import root tests verify prepared outputs before skipping package builds", () => {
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

void test("root builds fingerprint inputs before building and record outputs afterward", () => {
  const source = readFileSync(join(REPOSITORY_ROOT, "scripts/build/build-packages.mjs"), "utf8");
  const capture = source.indexOf("const preparedInputs = capturePreparedInputs(ROOT)");
  const packages = source.indexOf("buildPackages();", capture);
  const record = source.indexOf("recordPreparedOutputs(ROOT, preparedInputs)", packages);
  assert.ok(capture >= 0 && capture < packages);
  assert.ok(packages < record);
});

void test("root prepared tests verify package identity before and after the assertions", () => {
  const source = readFileSync(
    join(REPOSITORY_ROOT, "scripts/check/run-prepared-package-tests.mjs"),
    "utf8",
  );
  const rootRunner = source.indexOf("function runRootTests(");
  const beforeTests = source.indexOf("assertPreparedOutputs(ROOT)", rootRunner);
  const tests = source.indexOf('runNpm(["run", script]', beforeTests);
  const afterTests = source.indexOf("assertPreparedOutputs(ROOT)", tests);
  assert.ok(rootRunner >= 0 && rootRunner < beforeTests);
  assert.ok(beforeTests < tests && tests < afterTests);
});

void test("standalone package tests keep running their package build", () => {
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
