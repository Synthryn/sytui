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
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import {
  assertPreparedOutputs,
  capturePreparedInputs,
  recordPreparedOutputs,
} from "./prepared-output.mjs";
import { scanStyleBundleInputs } from "./build-style-bundle.mjs";
import { selectedScan } from "./style-source-scan-contract.test.mjs";
import { registerBuildPackageTests } from "./build-packages.test.mjs";

registerBuildPackageTests();

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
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
      "packages/sytui-host-node/package.json",
      '{"name":"@sytui/host-node","scripts":{"build":"npm run build:typescript && npm run build:native","build:typescript":"tsc -p tsconfig.build.json"},"native":{"artifact":"dist/native/sytui-napi.node"}}\n',
    ],
    [
      "packages/sytui-host-node/tsconfig.build.json",
      '{"compilerOptions":{"outDir":"dist","rootDir":"src"},"include":["src/**/*.ts"]}\n',
    ],
    ["packages/sytui-host-node/src/index.ts", "export {};\n"],
    ["packages/sytui-host-node/dist/index.js", "export {};\n"],
    ["packages/sytui-host-node/dist/native/sytui-napi.node", "native artifact\n"],
    [
      "packages/sytui-host-node/dist/native/manifest.json",
      '{"built":{"artifact":{"path":"dist/native/sytui-napi.node"}}}\n',
    ],
    ["packages/sytui-host-node/dist/native/provenance.json", "{}\n"],
    ["crates/engine/src/lib.rs", "pub fn run() {}\n"],
    ["scripts/build-packages.mjs", "build\n"],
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

void test(
  "prepared capture and recording use offline style Cargo and fail closed",
  { skip: process.platform === "win32" },
  () => {
    const root = fixture();
    const previous = { ...process.env };
    const log = join(root, "style-cargo.jsonl");
    const scan = {
      format: "sytui.style-scan",
      version: 1,
      inputIdentity: "0102030405060708",
      dependencyIdentity: "1112131415161718",
      files: [],
      candidates: 0,
      diagnostics: 0,
    };
    try {
      writeFileSync(
        join(root, "cargo"),
        `#!${process.execPath}
import(${JSON.stringify(pathToFileURL(join(root, "style-cargo.mjs")).href)});
`,
        { mode: 0o755 },
      );
      writeFileSync(
        join(root, "style-cargo.mjs"),
        `import { appendFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args.includes("--message-format=json-render-diagnostics")) {
  console.log(JSON.stringify({ reason: "compiler-artifact", target: { name: "style-bundle" }, executable: ${JSON.stringify(join(root, "cargo"))} }));
  process.exit(0);
}
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (process.env.SYTUI_TEST_CARGO_FAIL === "1") process.exit(17);
writeFileSync(args[args.indexOf("--scan-manifest") + 1], ${JSON.stringify(JSON.stringify(scan))});
`,
      );
      process.env.PATH = `${root}:${previous.PATH ?? ""}`;
      process.env.SYTUI_STYLE_CARGO_OFFLINE = "1";
      delete process.env.SYTUI_TEST_CARGO_FAIL;
      const calls = () =>
        readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
      const captured = capturePreparedInputs(root);
      assert.equal(calls().length, 1);
      process.env.SYTUI_TEST_CARGO_FAIL = "1";
      assert.throws(() => capturePreparedInputs(root), /Rust style scan failed \(17\)/u);
      assert.equal(calls().length, 2);
      assert.throws(() => recordPreparedOutputs(root, captured), /Rust style scan failed \(17\)/u);
      assert.equal(calls().length, 3);
      assert.throws(() => assertPreparedOutputs(root));
      delete process.env.SYTUI_TEST_CARGO_FAIL;
      const recorded = recordPreparedOutputs(root, captured);
      assert.equal(recorded.inputsSha256, captured.inputsSha256);
      assert.equal(calls().length, 5);
      assert.ok(
        calls().every((args) => args.includes("--root") && args.includes("--scan-manifest")),
      );
      assert.equal(process.env.SYTUI_STYLE_CARGO_OFFLINE, "1");
      assert.equal(process.env.CARGO_NET_OFFLINE, previous.CARGO_NET_OFFLINE);
    } finally {
      if (previous.PATH === undefined) delete process.env.PATH;
      else process.env.PATH = previous.PATH;
      if (previous.SYTUI_STYLE_CARGO_OFFLINE === undefined)
        delete process.env.SYTUI_STYLE_CARGO_OFFLINE;
      else process.env.SYTUI_STYLE_CARGO_OFFLINE = previous.SYTUI_STYLE_CARGO_OFFLINE;
      if (previous.SYTUI_TEST_CARGO_FAIL === undefined) delete process.env.SYTUI_TEST_CARGO_FAIL;
      else process.env.SYTUI_TEST_CARGO_FAIL = previous.SYTUI_TEST_CARGO_FAIL;
      rmSync(root, { force: true, recursive: true });
    }
  },
);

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
      const original = readFileSync(file);
      writeFileSync(file, Buffer.concat([original, Buffer.from("\n// build input changed\n")]));
      assert.throws(() => assertPreparedOutputs(root), /prepared package outputs are stale/u, path);
      writeFileSync(file, original);
      assert.doesNotThrow(() => assertPreparedOutputs(root));
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("prepared outputs select the built platform artifact and reject paths outside native output", () => {
  const root = fixture();
  const manifestPath = "packages/sytui-host-node/dist/native/manifest.json";
  const artifact = "dist/native/sytui-napi-linux-x64-gnu.node";
  try {
    rmSync(join(root, "packages/sytui-host-node/dist/native/sytui-napi.node"));
    write(root, `packages/sytui-host-node/${artifact}`, "Linux artifact\n");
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

void test("prepared outputs bind real showcase style sources outside package build roots", () => {
  const root = fixture();
  const path = "examples/sytui-showcase/src/themes.ts";
  try {
    write(root, path, readFileSync(join(REPOSITORY_ROOT, path)));
    const bundlePath = "packages/sytui-host-node/dist/style-bundle.bin";
    const nativePath = "packages/sytui-host-node/dist/native/sytui-napi.node";
    write(root, bundlePath, "existing bundle\n");
    const native = readFileSync(join(root, nativePath));
    assert.ok(scanStyleBundleInputs(root).files.some((file) => file.path === path));
    assert.equal(readFileSync(join(root, bundlePath), "utf8"), "existing bundle\n");
    assert.deepEqual(readFileSync(join(root, nativePath)), native);
    recordPreparedOutputs(root, capturePreparedInputs(root));
    write(
      root,
      path,
      `${readFileSync(join(root, path), "utf8")}\nexport const extraStyle = "bg-red-500";\n`,
    );
    assert.throws(() => assertPreparedOutputs(root), /prepared package outputs are stale/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

const PROVIDER_MANIFEST = {
  name: "@sytui/provider",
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
    '{"name":"@sytui/consumer","scripts":{"build":"tsc -p tsconfig.build.json"}}\n',
  );
  write(root, "packages/consumer/tsconfig.build.json", WORKSPACE_BUILD_CONFIG);
  write(
    root,
    "packages/consumer/src/index.ts",
    'import { provided } from "@sytui/provider";\nexport const total: number = provided + 1;\n',
  );
  mkdirSync(join(root, "node_modules/@sytui"), { recursive: true });
  symlinkSync("../../packages/provider", join(root, "node_modules/@sytui/provider"));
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
      "node_modules/@sytui/provider/package.json",
      `${JSON.stringify(PROVIDER_MANIFEST)}\n`,
    );
    write(
      outer,
      "node_modules/@sytui/provider/dist/index.d.ts",
      "export declare const provided: string;\n",
    );
    const root = workspaceFixture(outer);
    const beforeBuild = capturePreparedInputs(root);
    emitProviderDeclarations(root);
    recordPreparedOutputs(root, beforeBuild);
    assert.equal(capturePreparedInputs(root).inputsSha256, beforeBuild.inputsSha256);

    write(
      outer,
      "node_modules/@sytui/provider/dist/index.d.ts",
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
      /no unambiguous source: @sytui\/provider \./u,
    ],
    [
      "wildcard subpath",
      (root) =>
        write(
          root,
          "packages/provider/package.json",
          JSON.stringify({ ...PROVIDER_MANIFEST, exports: { "./*": { types: "./dist/*.d.ts" } } }),
        ),
      /no unambiguous source: @sytui\/provider \.\/\*/u,
    ],
    [
      "declaration without authored source",
      (root) => rmSync(join(root, "packages/provider/src/index.ts")),
      /no unambiguous source: @sytui\/provider \./u,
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
      /ambiguous: @sytui\/provider/u,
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

void test("prepared outputs bind canonical scanner inputs on addition and deletion", () => {
  const root = fixture();
  try {
    for (const path of ["docs/guide.md", "bindings/python/view.py", "README.md"]) {
      recordPreparedOutputs(root, capturePreparedInputs(root));
      write(root, path, '"bg-red-500"\n');
      assert.ok(scanStyleBundleInputs(root).files.some((file) => file.path === path));
      assert.throws(() => assertPreparedOutputs(root), /prepared package outputs are stale/u);
      recordPreparedOutputs(root, capturePreparedInputs(root));
      rmSync(join(root, path));
      assert.throws(() => assertPreparedOutputs(root), /prepared package outputs are stale/u);
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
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
  const source = readFileSync(join(REPOSITORY_ROOT, "scripts/build-packages.mjs"), "utf8");
  const capture = source.indexOf("const preparedInputs = capturePreparedInputs(ROOT)");
  const packages = source.indexOf("buildPackages();", capture);
  const styles = source.indexOf("buildStyleBundle();", packages);
  const record = source.indexOf("recordPreparedOutputs(ROOT, preparedInputs)", styles);
  assert.ok(capture >= 0 && capture < packages);
  assert.ok(packages < styles && styles < record);
});

void test("root prepared tests verify package identity before and after the assertions", () => {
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

void test(
  "prepared selected styles bind mode-only and zero-style source changes",
  { skip: process.platform === "win32" },
  async () => {
    const root = fixture();
    const previous = { ...process.env };
    try {
      for (const path of [
        "scripts/prepared-output.mjs",
        "scripts/build-style-bundle.mjs",
        "scripts/style-cargo-environment.mjs",
        "scripts/cargo-dev.mjs",
        "scripts/style-source-scan.mjs",
        "spec/sytui/style-source-scan.json",
      ]) {
        write(root, path, readFileSync(join(REPOSITORY_ROOT, path)));
      }
      const sourcePath = "examples/style/src/zero.ts";
      write(root, sourcePath, "const value = 1;\n");
      const profile = { sourceProfile: "sdk-style-v1", sourceGlobs: ["examples/*/src/**"] };
      write(root, "style-bundle.config.json", JSON.stringify(profile));
      let reportingRevision = selectedScan().contractRevision;
      let ordinaryRejections = [];
      let constructedRecords = [];
      const snapshot = () => {
        const bytes = readFileSync(join(root, sourcePath));
        const files = [
          {
            path: sourcePath,
            bytes: bytes.length,
            digest: createHash("sha256").update(bytes).digest("hex").slice(0, 16),
          },
        ];
        if (profile.sourceProfile === "sdk-style-v1")
          return selectedScan({
            files,
            contractRevision: reportingRevision,
            constructedRecords,
            coverage: { complete: true, files: 1, sourceBytes: bytes.length },
            work: {
              admissionAttempts: ordinaryRejections.length,
              admissionBytes: ordinaryRejections.length,
              rejected: ordinaryRejections.length,
              ordinaryRejections,
            },
          });
        return {
          format: "sytui.style-scan",
          version: 1,
          inputIdentity: "2122232425262728",
          dependencyIdentity: "3132333435363738",
          files,
          candidates: 0,
          diagnostics: 0,
        };
      };
      write(root, "snapshot.json", JSON.stringify(snapshot()));
      writeFileSync(
        join(root, "cargo"),
        `#!${process.execPath}\nimport(${JSON.stringify(pathToFileURL(join(root, "style-cargo.mjs")).href)});\n`,
        {
          mode: 0o755,
        },
      );
      write(
        root,
        "style-cargo.mjs",
        `import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args.includes("--message-format=json-render-diagnostics")) {
  console.log(JSON.stringify({ reason: "compiler-artifact", target: { name: "style-bundle" }, executable: ${JSON.stringify(join(root, "cargo"))} }));
  process.exit(0);
}
const snapshot = JSON.parse(readFileSync(${JSON.stringify(join(root, "snapshot.json"))}, "utf8"));
const profile = args.indexOf("--source-profile");
if ((snapshot.version === 3) !== (profile !== -1 && args[profile + 1] === "sdk-style-v1")) throw new Error("profile transport mismatch");
writeFileSync(args[args.indexOf("--scan-manifest") + 1], JSON.stringify(snapshot));
`,
      );
      process.env.PATH = `${root}:${previous.PATH ?? ""}`;
      const copied = await import(pathToFileURL(join(root, "scripts/prepared-output.mjs")).href);
      const selected = copied.capturePreparedInputs(root);
      constructedRecords = [{ file: sourcePath, span: [0, 2] }];
      write(root, "snapshot.json", JSON.stringify(snapshot()));
      const traced = copied.capturePreparedInputs(root);
      assert.notEqual(traced.inputsSha256, selected.inputsSha256);
      constructedRecords.push({ file: sourcePath, span: [0, 2] });
      write(root, "snapshot.json", JSON.stringify(snapshot()));
      assert.notEqual(copied.capturePreparedInputs(root).inputsSha256, traced.inputsSha256);
      reportingRevision = "0.1";
      write(root, "snapshot.json", JSON.stringify(snapshot()));
      assert.throws(
        () => copied.capturePreparedInputs(root),
        /selected style scan contract is incompatible/u,
      );
      reportingRevision = "0.3";
      write(root, "snapshot.json", JSON.stringify(snapshot()));
      const beforeRejections = copied.capturePreparedInputs(root);
      ordinaryRejections = [
        { stage: "tokenizer", code: "ControlCharacter", count: 1, overlongCount: 0 },
      ];
      write(root, "snapshot.json", JSON.stringify(snapshot()));
      assert.notEqual(
        copied.capturePreparedInputs(root).inputsSha256,
        beforeRejections.inputsSha256,
      );
      profile.sourceProfile = "lexical-v1";
      write(root, "style-bundle.config.json", JSON.stringify(profile));
      write(root, "snapshot.json", JSON.stringify(snapshot()));
      const generic = copied.capturePreparedInputs(root);
      assert.notEqual(generic.inputsSha256, selected.inputsSha256);
      write(root, sourcePath, "const value = 2;\n");
      write(root, "snapshot.json", JSON.stringify(snapshot()));
      assert.notEqual(copied.capturePreparedInputs(root).inputsSha256, generic.inputsSha256);
    } finally {
      process.env = previous;
      rmSync(root, { recursive: true, force: true });
    }
  },
);
