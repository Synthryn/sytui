import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildStyleBundle,
  runRustStyleBundle,
  runRustStyleBundleValidator,
  runRustStyleScan,
  watchStyleBundle,
} from "./build-style-bundle.mjs";
import { assertHermeticBuildEnvironment } from "../packages/sytui-host-node/scripts/build-native.mjs";
import {
  registerStyleSourceScanContractTests,
  selectedScan,
} from "./style-source-scan-contract.test.mjs";

registerStyleSourceScanContractTests();

function isCargoFlagEnvironment(key) {
  return (
    key === "RUSTFLAGS" ||
    key === "CARGO_ENCODED_RUSTFLAGS" ||
    key === "CARGO_BUILD_RUSTFLAGS" ||
    key === "CARGO_BUILD_TARGET" ||
    (key.startsWith("CARGO_TARGET_") && (key.endsWith("_RUSTFLAGS") || key.endsWith("_LINKER")))
  );
}

function clearCargoFlagEnvironment() {
  for (const key of Object.keys(process.env)) {
    if (isCargoFlagEnvironment(key)) Reflect.deleteProperty(process.env, key);
  }
}

function restoreCargoFlagEnvironment(previous) {
  for (const key of new Set([
    ...Object.keys(previous).filter(isCargoFlagEnvironment),
    ...Object.keys(process.env).filter(isCargoFlagEnvironment),
  ])) {
    if (previous[key] === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = previous[key];
  }
}

function restoreEnvironment(previous, keys) {
  for (const key of keys) {
    if (previous[key] === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = previous[key];
  }
}

function readJsonLines(path) {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

function defaultRootFlags(root) {
  const physical = realpathSync.native(root);
  const remap = `--remap-path-prefix=${physical}=/sytui`;
  return process.platform === "darwin"
    ? [
        "-Clink-arg=-Xlinker",
        "-Clink-arg=-oso_prefix",
        "-Clink-arg=-Xlinker",
        `-Clink-arg=${physical}/`,
        remap,
      ].join("\u001f")
    : remap;
}

const buildArguments = [
  "build",
  "--quiet",
  "--locked",
  "--package",
  "sytui-engine",
  "--bin",
  "style-bundle",
  "--message-format=json-render-diagnostics",
];

function createStyleCargoFixture() {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-offline-"));
  const cargoRoot = join(root, "workspace with spaces");
  const log = join(root, "cargo.jsonl");
  const environmentLog = join(root, "environment.jsonl");
  const buildLog = join(root, "cargo-build.jsonl");
  mkdirSync(cargoRoot);
  const options = {
    root: cargoRoot,
    output: join(cargoRoot, "bundle.bin"),
    scanManifest: join(cargoRoot, "scan.json"),
    metadata: join(cargoRoot, "metadata.json"),
    sourceGlobs: ["**/*.ts", "source with spaces.ts"],
  };
  writeFileSync(
    join(root, "cargo"),
    `#!${process.execPath}
import(${JSON.stringify(pathToFileURL(join(root, "cargo.mjs")).href)});
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(root, "cargo.mjs"),
    `import { appendFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args.includes("--message-format=json-render-diagnostics")) {
  appendFileSync(${JSON.stringify(buildLog)}, JSON.stringify(args) + "\\n");
  console.log(JSON.stringify({ reason: "compiler-artifact", target: { name: "style-bundle" }, executable: ${JSON.stringify(join(root, "cargo"))} }));
  process.exit(0);
}
appendFileSync(${JSON.stringify(environmentLog)}, JSON.stringify({
  debug: process.env.CARGO_PROFILE_DEV_DEBUG,
  incremental: process.env.CARGO_PROFILE_DEV_INCREMENTAL,
  globalIncremental: process.env.CARGO_INCREMENTAL,
  jobs: process.env.CARGO_BUILD_JOBS,
  codegenUnits: process.env.CARGO_PROFILE_DEV_CODEGEN_UNITS,
  encodedFlags: process.env.CARGO_ENCODED_RUSTFLAGS,
  legacyFlags: process.env.RUSTFLAGS,
  buildFlags: process.env.CARGO_BUILD_RUSTFLAGS,
  targetFlags: process.env.CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUSTFLAGS,
  buildTarget: process.env.CARGO_BUILD_TARGET,
  targetLinker: process.env.CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER,
  cwd: process.cwd(),
}) + "\\n");
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (process.env.SYTUI_TEST_CARGO_FAIL === "1") process.exit(17);
const scan = args.indexOf("--scan-manifest");
if (scan !== -1) writeFileSync(args[scan + 1], ${JSON.stringify(JSON.stringify({ format: "sytui.style-scan", version: 1, inputIdentity: "0102030405060708", dependencyIdentity: "1112131415161718", files: [], candidates: 0, diagnostics: 0 }))});
const output = args.indexOf("--output");
if (output !== -1) writeFileSync(args[output + 1], Buffer.from(${JSON.stringify([...validBundle()])}));
const metadata = args.indexOf("--metadata");
if (metadata !== -1) writeFileSync(args[metadata + 1], ${JSON.stringify(JSON.stringify(fakeBundleMetadata()))});
`,
  );
  return {
    root,
    cargoRoot,
    options,
    cargoHome: join(root, "cargo-home"),
    remapFlag: `--remap-path-prefix=${realpathSync.native(cargoRoot)}=/sytui`,
    calls: () => readJsonLines(log),
    buildCalls: () => (existsSync(buildLog) ? readJsonLines(buildLog) : []),
    childEnvironments: () => readJsonLines(environmentLog),
    cleanup: () => rmSync(root, { force: true, recursive: true }),
  };
}

function assertLatestCargoEnvironment(fixture, select, expected) {
  assert.deepEqual(
    fixture.childEnvironments().slice(-3).map(select),
    Array.from({ length: 3 }, () => expected),
  );
}

void test(
  "style Cargo offline policy preserves arguments and fails without fallback",
  { skip: process.platform === "win32" },
  () => {
    const fixture = createStyleCargoFixture();
    const { root, cargoRoot, options, calls, buildCalls, childEnvironments, cargoHome, cleanup } =
      fixture;
    const previous = { ...process.env };
    const invoke = () => {
      runRustStyleScan(options);
      runRustStyleBundle(options);
      runRustStyleBundleValidator({ ...options, artifact: options.output });
    };
    try {
      clearCargoFlagEnvironment();
      process.env.CARGO_HOME = cargoHome;
      process.env.PATH = `${root}${process.platform === "win32" ? ";" : ":"}${previous.PATH ?? ""}`;
      delete process.env.SYTUI_LOCAL_VALIDATION_LIMITS;
      delete process.env.SYTUI_CI_RUST_DEV_LIMITS;
      delete process.env.SYTUI_STYLE_CARGO_OFFLINE;
      delete process.env.SYTUI_TEST_CARGO_FAIL;
      invoke();
      const baseline = calls();
      const baselineEnvironment = childEnvironments();
      assert.equal(baseline.length, 3);
      assert.deepEqual(
        baselineEnvironment.map(({ encodedFlags }) => encodedFlags),
        Array.from({ length: 3 }, () => defaultRootFlags(cargoRoot)),
      );
      assert.deepEqual(
        baselineEnvironment.map(({ cwd }) => cwd),
        [
          realpathSync.native(cargoRoot),
          realpathSync.native(cargoRoot),
          realpathSync.native(cargoRoot),
        ],
      );
      assert.equal(process.env.CARGO_ENCODED_RUSTFLAGS, undefined);
      assert.deepEqual(
        buildCalls(),
        Array.from({ length: 3 }, () => buildArguments),
      );
      assert.deepEqual(baseline, [
        [
          "--root",
          cargoRoot,
          "--scan-manifest",
          options.scanManifest,
          "--source-glob",
          "**/*.ts",
          "--source-glob",
          "source with spaces.ts",
        ],
        [
          "--root",
          cargoRoot,
          "--output",
          options.output,
          "--scan-manifest",
          options.scanManifest,
          "--metadata",
          options.metadata,
          "--source-glob",
          "**/*.ts",
          "--source-glob",
          "source with spaces.ts",
        ],
        ["--validate", options.output, "--metadata", options.metadata],
      ]);
      assert.deepEqual(baseline[0].slice(-4), [
        "--source-glob",
        "**/*.ts",
        "--source-glob",
        "source with spaces.ts",
      ]);
      process.env.SYTUI_STYLE_CARGO_OFFLINE = "0";
      const beforeCargoNetOffline = calls().length;
      invoke();
      assert.deepEqual(calls().slice(beforeCargoNetOffline), baseline);
      process.env.SYTUI_STYLE_CARGO_OFFLINE = "1";
      const beforeOffline = calls().length;
      invoke();
      assert.deepEqual(calls().slice(beforeOffline), baseline);
      assert.deepEqual(
        buildCalls().slice(-3),
        Array.from({ length: 3 }, () => ["--offline", ...buildArguments]),
      );
      assert.equal(process.env.CARGO_NET_OFFLINE, previous.CARGO_NET_OFFLINE);
      assert.equal(process.env.SYTUI_STYLE_CARGO_OFFLINE, "1");
      assert.doesNotThrow(() =>
        assertHermeticBuildEnvironment({ SYTUI_STYLE_CARGO_OFFLINE: "1" }, cargoRoot),
      );
      assert.throws(
        () =>
          assertHermeticBuildEnvironment(
            { SYTUI_STYLE_CARGO_OFFLINE: "1", CARGO_NET_OFFLINE: "1" },
            cargoRoot,
          ),
        /CARGO_NET_OFFLINE/u,
      );
      const beforeInvalidOffline = calls().length;
      for (const value of ["", "true", "2", " 1"]) {
        process.env.SYTUI_STYLE_CARGO_OFFLINE = value;
        assert.throws(invoke, /SYTUI_STYLE_CARGO_OFFLINE must be 0 or 1/u);
        assert.equal(calls().length, beforeInvalidOffline);
      }
      process.env.SYTUI_STYLE_CARGO_OFFLINE = "1";
      process.env.SYTUI_TEST_CARGO_FAIL = "1";
      const beforeFailure = calls().length;
      assert.throws(invoke, /Rust style scan failed \(17\)/u);
      assert.equal(calls().length, beforeFailure + 1);
      assert.throws(() => runRustStyleBundle(options), /Rust style bundle build failed \(17\)/u);
      assert.throws(
        () => runRustStyleBundleValidator({ ...options, artifact: options.output }),
        /Rust style bundle validation failed \(17\)/u,
      );
      assert.equal(calls().length, beforeFailure + 3);
      delete process.env.SYTUI_TEST_CARGO_FAIL;
      const buildOptions = {
        root: cargoRoot,
        output: options.output,
        metadata: options.metadata,
        manifest: join(root, "manifest.json"),
        sourceMap: join(root, "map.json"),
        cacheDirectory: join(root, "cache"),
      };
      const beforeBuild = buildCalls().length;
      assert.equal(buildStyleBundle(buildOptions).rebuilt, true);
      const beforeReuse = calls().length;
      assert.equal(buildStyleBundle(buildOptions).rebuilt, false);
      const reusedCalls = calls().slice(beforeReuse);
      assert.ok(reusedCalls.some((args) => args.includes("--validate")));
      assert.ok(
        buildCalls()
          .slice(beforeBuild)
          .every((args) => args[0] === "--offline"),
      );
      process.env.SYTUI_CI_RUST_DEV_LIMITS = "1";
      process.env.CARGO_INCREMENTAL = "1";
      invoke();
      const limitedEnvironments = childEnvironments().slice(-3);
      assert.deepEqual(
        limitedEnvironments.map(
          ({ debug, globalIncremental, jobs, codegenUnits, encodedFlags, cwd }) => [
            debug,
            globalIncremental,
            jobs,
            codegenUnits,
            encodedFlags,
            cwd,
          ],
        ),
        Array.from({ length: 3 }, () => [
          "0",
          "0",
          "1",
          "16",
          defaultRootFlags(cargoRoot),
          realpathSync.native(cargoRoot),
        ]),
      );
      assert.equal(process.env.CARGO_INCREMENTAL, "1");
      assert.equal(process.env.CARGO_ENCODED_RUSTFLAGS, undefined);
      assert.equal(process.env.CARGO_HOME, join(root, "cargo-home"));
      assert.equal(process.env.CARGO_PROFILE_DEV_DEBUG, previous.CARGO_PROFILE_DEV_DEBUG);
      assert.equal(
        process.env.CARGO_PROFILE_DEV_INCREMENTAL,
        previous.CARGO_PROFILE_DEV_INCREMENTAL,
      );
      assert.doesNotThrow(() =>
        assertHermeticBuildEnvironment({ SYTUI_CI_RUST_DEV_LIMITS: "1" }, cargoRoot),
      );
      assert.throws(
        () => assertHermeticBuildEnvironment({ CARGO_BUILD_JOBS: "1" }, cargoRoot),
        /CARGO_BUILD_JOBS/u,
      );
      assert.throws(
        () => assertHermeticBuildEnvironment({ CARGO_PROFILE_DEV_DEBUG: "0" }, cargoRoot),
        /CARGO_PROFILE_DEV_DEBUG/u,
      );
    } finally {
      restoreCargoFlagEnvironment(previous);
      restoreEnvironment(previous, [
        "CARGO_HOME",
        "CARGO_INCREMENTAL",
        "SYTUI_LOCAL_VALIDATION_LIMITS",
        "SYTUI_CI_RUST_DEV_LIMITS",
        "PATH",
        "SYTUI_STYLE_CARGO_OFFLINE",
        "SYTUI_TEST_CARGO_FAIL",
      ]);
      cleanup();
    }
  },
);

void test(
  "style Cargo local and CI limits change only child build resources",
  { skip: process.platform === "win32" },
  () => {
    const fixture = createStyleCargoFixture();
    const { root, options, cargoHome, cleanup, childEnvironments } = fixture;
    const previous = { ...process.env };
    const invoke = () => {
      runRustStyleScan(options);
      runRustStyleBundle(options);
      return runRustStyleBundleValidator({ ...options, artifact: options.output });
    };
    const cases = [
      { limits: undefined, callerJobs: "8", childJobs: "8" },
      { limits: "0", callerJobs: "8", childJobs: "8" },
      { limits: "true", callerJobs: "8", childJobs: "8" },
      { limits: "1", callerJobs: "8", childJobs: "1" },
      { limits: undefined, callerJobs: undefined, childJobs: undefined },
      { limits: "0", callerJobs: undefined, childJobs: undefined },
      { limits: "true", callerJobs: undefined, childJobs: undefined },
    ];
    try {
      clearCargoFlagEnvironment();
      process.env.CARGO_HOME = cargoHome;
      process.env.PATH = `${root}${process.platform === "win32" ? ";" : ":"}${previous.PATH ?? ""}`;
      process.env.SYTUI_STYLE_CARGO_OFFLINE = "0";
      Reflect.deleteProperty(process.env, "SYTUI_CI_RUST_DEV_LIMITS");
      let environmentIndex = 0;
      for (const { limits, callerJobs, childJobs } of cases) {
        if (limits === undefined)
          Reflect.deleteProperty(process.env, "SYTUI_LOCAL_VALIDATION_LIMITS");
        else process.env.SYTUI_LOCAL_VALIDATION_LIMITS = limits;
        if (callerJobs === undefined) Reflect.deleteProperty(process.env, "CARGO_BUILD_JOBS");
        else process.env.CARGO_BUILD_JOBS = callerJobs;

        assert.deepEqual(invoke(), fakeBundleMetadata());
        assert.deepEqual(
          childEnvironments()
            .slice(environmentIndex, environmentIndex + 3)
            .map(({ jobs }) => jobs),
          [childJobs, childJobs, childJobs],
        );
        assert.equal(process.env.CARGO_BUILD_JOBS, callerJobs);
        environmentIndex += 3;
      }

      process.env.SYTUI_LOCAL_VALIDATION_LIMITS = "1";
      process.env.SYTUI_CI_RUST_DEV_LIMITS = "1";
      process.env.CARGO_BUILD_JOBS = "8";
      process.env.CARGO_INCREMENTAL = "9";
      process.env.CARGO_PROFILE_DEV_DEBUG = "7";
      process.env.CARGO_PROFILE_DEV_INCREMENTAL = "true";
      assert.deepEqual(invoke(), fakeBundleMetadata());
      assert.deepEqual(
        childEnvironments()
          .slice(environmentIndex)
          .map(({ jobs, globalIncremental, debug, incremental, codegenUnits }) => [
            jobs,
            globalIncremental,
            debug,
            incremental,
            codegenUnits,
          ]),
        Array.from({ length: 3 }, () => ["1", "0", "0", "true", "16"]),
      );
      assert.equal(process.env.CARGO_BUILD_JOBS, "8");
      assert.equal(process.env.CARGO_INCREMENTAL, "9");
      assert.equal(process.env.CARGO_PROFILE_DEV_DEBUG, "7");
      assert.equal(process.env.CARGO_PROFILE_DEV_INCREMENTAL, "true");
    } finally {
      restoreCargoFlagEnvironment(previous);
      restoreEnvironment(previous, [
        "CARGO_HOME",
        "CARGO_BUILD_JOBS",
        "CARGO_INCREMENTAL",
        "CARGO_PROFILE_DEV_DEBUG",
        "CARGO_PROFILE_DEV_INCREMENTAL",
        "SYTUI_CI_RUST_DEV_LIMITS",
        "SYTUI_LOCAL_VALIDATION_LIMITS",
        "SYTUI_STYLE_CARGO_OFFLINE",
        "PATH",
      ]);
      cleanup();
    }
  },
);

void test(
  "style Cargo root remap preserves explicit flags and passes through implicit configuration",
  { skip: process.platform === "win32" },
  () => {
    const fixture = createStyleCargoFixture();
    const { root, cargoRoot, options, remapFlag, calls, childEnvironments, cargoHome, cleanup } =
      fixture;
    const previous = { ...process.env };
    const invoke = () => {
      runRustStyleScan(options);
      runRustStyleBundle(options);
      runRustStyleBundleValidator({ ...options, artifact: options.output });
    };
    const latestEnvironment = () => childEnvironments().slice(-3);
    try {
      clearCargoFlagEnvironment();
      process.env.CARGO_HOME = cargoHome;
      process.env.PATH = `${root}${process.platform === "win32" ? ";" : ":"}${previous.PATH ?? ""}`;
      delete process.env.SYTUI_LOCAL_VALIDATION_LIMITS;
      delete process.env.SYTUI_CI_RUST_DEV_LIMITS;
      delete process.env.SYTUI_STYLE_CARGO_OFFLINE;
      delete process.env.SYTUI_TEST_CARGO_FAIL;
      invoke();
      assertLatestCargoEnvironment(
        fixture,
        ({ encodedFlags }) => encodedFlags,
        defaultRootFlags(cargoRoot),
      );
      assert.deepEqual(
        latestEnvironment().map(({ cwd }) => cwd),
        [
          realpathSync.native(cargoRoot),
          realpathSync.native(cargoRoot),
          realpathSync.native(cargoRoot),
        ],
      );
      assert.equal(process.env.CARGO_ENCODED_RUSTFLAGS, undefined);

      for (const [key, value, field] of [
        ["CARGO_BUILD_TARGET", "aarch64-apple-darwin", "buildTarget"],
        ["CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER", "configured-linker", "targetLinker"],
      ]) {
        process.env[key] = value;
        invoke();
        assertLatestCargoEnvironment(fixture, (entry) => [entry.encodedFlags, entry[field]], [
          remapFlag,
          value,
        ]);
        assert.equal(process.env[key], value);
        Reflect.deleteProperty(process.env, key);
      }

      process.env.CARGO_ENCODED_RUSTFLAGS = "--cfg=encoded-one\u001f--cfg=encoded-two";
      process.env.RUSTFLAGS = "--cfg=legacy-ignored";
      invoke();
      assert.deepEqual(
        latestEnvironment().map(({ encodedFlags, legacyFlags }) => [encodedFlags, legacyFlags]),
        Array.from({ length: 3 }, () => [
          `--cfg=encoded-one\u001f--cfg=encoded-two\u001f${remapFlag}`,
          "--cfg=legacy-ignored",
        ]),
      );
      assert.equal(process.env.CARGO_ENCODED_RUSTFLAGS, "--cfg=encoded-one\u001f--cfg=encoded-two");
      assert.equal(process.env.RUSTFLAGS, "--cfg=legacy-ignored");

      process.env.CARGO_ENCODED_RUSTFLAGS = "";
      invoke();
      assert.deepEqual(
        latestEnvironment().map(({ encodedFlags }) => encodedFlags),
        [remapFlag, remapFlag, remapFlag],
      );
      assert.equal(process.env.CARGO_ENCODED_RUSTFLAGS, "");

      process.env.RUSTFLAGS =
        "\u0085--cfg=leading\u0085 \u00a0--cfg=middle\u00a0 \uFEFF--cfg=feff\uFEFF --cfg=tab\tinside \u1680\t\u00a0";
      Reflect.deleteProperty(process.env, "CARGO_ENCODED_RUSTFLAGS");
      invoke();
      assert.deepEqual(
        latestEnvironment().map(({ encodedFlags, legacyFlags }) => [encodedFlags, legacyFlags]),
        Array.from({ length: 3 }, () => [
          `--cfg=leading\u001f--cfg=middle\u001f\uFEFF--cfg=feff\uFEFF\u001f--cfg=tab\tinside\u001f${remapFlag}`,
          "\u0085--cfg=leading\u0085 \u00a0--cfg=middle\u00a0 \uFEFF--cfg=feff\uFEFF --cfg=tab\tinside \u1680\t\u00a0",
        ]),
      );
      assert.equal(process.env.CARGO_ENCODED_RUSTFLAGS, undefined);
      assert.equal(
        process.env.RUSTFLAGS,
        "\u0085--cfg=leading\u0085 \u00a0--cfg=middle\u00a0 \uFEFF--cfg=feff\uFEFF --cfg=tab\tinside \u1680\t\u00a0",
      );
      process.env.RUSTFLAGS = "--cfg=one\u001f--cfg=two";
      invoke();
      assert.deepEqual(
        latestEnvironment().map(({ encodedFlags, legacyFlags }) => [encodedFlags, legacyFlags]),
        Array.from({ length: 3 }, () => [undefined, "--cfg=one\u001f--cfg=two"]),
      );
      assert.equal(process.env.CARGO_ENCODED_RUSTFLAGS, undefined);
      assert.equal(process.env.RUSTFLAGS, "--cfg=one\u001f--cfg=two");
      Reflect.deleteProperty(process.env, "RUSTFLAGS");

      mkdirSync(join(cargoRoot, ".cargo"), { recursive: true });
      writeFileSync(join(cargoRoot, ".cargo", "config.toml"), "[build]\n");
      invoke();
      assert.deepEqual(
        latestEnvironment().map(({ encodedFlags }) => encodedFlags),
        [undefined, undefined, undefined],
      );
      rmSync(join(cargoRoot, ".cargo"), { force: true, recursive: true });
      mkdirSync(join(root, ".cargo"));
      writeFileSync(join(root, ".cargo/config.toml"), "[build]\n");
      invoke();
      assertLatestCargoEnvironment(fixture, ({ encodedFlags }) => encodedFlags, undefined);
      rmSync(join(root, ".cargo"), { recursive: true });
      const physical = join(root, "physical/workspace");
      const alias = join(root, "alias/workspace");
      mkdirSync(physical, { recursive: true });
      mkdirSync(join(root, "alias"));
      symlinkSync(physical, alias, "dir");
      const invokeAlias = () => {
        runRustStyleScan({ ...options, root: alias });
        runRustStyleBundle({ ...options, root: alias });
        runRustStyleBundleValidator({ ...options, root: alias, artifact: options.output });
      };
      invokeAlias();
      assertLatestCargoEnvironment(
        fixture,
        ({ encodedFlags }) => encodedFlags,
        defaultRootFlags(physical),
      );
      for (const parent of ["physical", "alias"]) {
        const config = join(root, parent, ".cargo");
        mkdirSync(config);
        writeFileSync(join(config, "config.toml"), "[build]\n");
        invokeAlias();
        assertLatestCargoEnvironment(fixture, ({ encodedFlags }) => encodedFlags, undefined);
        rmSync(config, { recursive: true });
      }
      mkdirSync(cargoHome, { recursive: true });
      writeFileSync(join(cargoHome, "config"), "[build]\n");
      invoke();
      assert.deepEqual(
        latestEnvironment().map(({ encodedFlags }) => encodedFlags),
        [undefined, undefined, undefined],
      );
      rmSync(join(cargoHome, "config"));
      const userHome = join(root, "isolated-home");
      mkdirSync(join(userHome, ".cargo"), { recursive: true });
      writeFileSync(join(userHome, ".cargo/config.toml"), "[build]\n");
      process.env.HOME = userHome;
      process.env.CARGO_HOME = "";
      invoke();
      assertLatestCargoEnvironment(fixture, ({ encodedFlags }) => encodedFlags, undefined);
      assert.equal(process.env.CARGO_HOME, "");
      assert.equal(process.env.HOME, userHome);
      restoreEnvironment(previous, ["HOME"]);
      const physicalCargoHome = join(root, "physical/cargo-home");
      mkdirSync(physicalCargoHome);
      writeFileSync(join(physicalCargoHome, "config.toml"), "[build]\n");
      process.env.CARGO_HOME = "../cargo-home";
      invokeAlias();
      assertLatestCargoEnvironment(fixture, ({ encodedFlags }) => encodedFlags, undefined);
      assert.equal(process.env.CARGO_HOME, "../cargo-home");
      process.env.CARGO_HOME = cargoHome;

      const tabRoot = join(root, "workspace\twith tab");
      mkdirSync(tabRoot);
      process.env.CARGO_BUILD_RUSTFLAGS = "--cfg=build-env";
      const beforeControlRoot = calls().length;
      runRustStyleScan({ ...options, root: tabRoot });
      runRustStyleBundle({ ...options, root: tabRoot });
      runRustStyleBundleValidator({ ...options, root: tabRoot, artifact: options.output });
      assert.equal(calls().length, beforeControlRoot + 3);
      assert.deepEqual(
        latestEnvironment().map(({ encodedFlags, buildFlags, cwd }) => [
          encodedFlags,
          buildFlags,
          cwd,
        ]),
        Array.from({ length: 3 }, () => [
          undefined,
          "--cfg=build-env",
          realpathSync.native(tabRoot),
        ]),
      );
      assert.equal(process.env.CARGO_BUILD_RUSTFLAGS, "--cfg=build-env");
      assert.equal(process.env.CARGO_ENCODED_RUSTFLAGS, undefined);
      Reflect.deleteProperty(process.env, "CARGO_BUILD_RUSTFLAGS");
      rmSync(tabRoot, { force: true, recursive: true });
      process.env.CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUSTFLAGS = "--cfg=target-env";
      invoke();
      assert.deepEqual(
        latestEnvironment().map(({ encodedFlags, targetFlags }) => [encodedFlags, targetFlags]),
        Array.from({ length: 3 }, () => [undefined, "--cfg=target-env"]),
      );
      Reflect.deleteProperty(process.env, "CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUSTFLAGS");

      const beforeInvalidRoots = calls().length;
      assert.throws(
        () => runRustStyleScan({ ...options, root: `${cargoRoot}\u001funsafe` }),
        /style Cargo root cannot contain control characters.*U\+001F/u,
      );
      assert.throws(
        () => runRustStyleScan({ ...options, root: `${cargoRoot}\u0000unsafe` }),
        /style Cargo root cannot contain control characters.*NUL/u,
      );
      assert.equal(calls().length, beforeInvalidRoots);
      assert.equal(process.env.CARGO_ENCODED_RUSTFLAGS, undefined);
      assert.equal(process.env.RUSTFLAGS, undefined);
      assert.equal(process.env.CARGO_HOME, cargoHome);
    } finally {
      restoreCargoFlagEnvironment(previous);
      restoreEnvironment(previous, [
        "CARGO_HOME",
        "HOME",
        "PATH",
        "SYTUI_LOCAL_VALIDATION_LIMITS",
        "SYTUI_CI_RUST_DEV_LIMITS",
        "SYTUI_STYLE_CARGO_OFFLINE",
        "SYTUI_TEST_CARGO_FAIL",
      ]);
      cleanup();
    }
  },
);

void test("style bundle reuses a stable Rust scan and invalidates custom globs", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-build-"));
  const output = join(root, "dist", "style-bundle.bin");
  const metadata = join(root, "dist", "style-bundle.json");
  const manifest = join(root, "dist", "style-bundle.manifest.json");
  const sourceMap = join(root, "dist", "style-bundle.map.json");
  const cacheDirectory = join(root, "cache");
  writeFileSync(join(root, "source.ts"), 'const classes = "p-1";\n');
  writeFileSync(join(root, "theme.json"), '{"surface":"canvas"}\n');
  let builds = 0;
  const scan = ({ root: scanRoot, sourceGlobs }) => fakeScan(scanRoot, sourceGlobs);
  const run = ({ output: path, scanManifest: scanPath, metadata: metadataPath, sourceGlobs }) => {
    builds += 1;
    const snapshot = fakeScan(root, sourceGlobs);
    writeJson(scanPath, snapshot);
    writeJson(metadataPath, fakeBundleMetadata());
    writeFileSync(path, validBundle());
  };
  const validate = () => fakeBundleMetadata();
  try {
    const first = buildStyleBundle({
      root,
      output,
      metadata,
      manifest,
      sourceMap,
      cacheDirectory,
      scan,
      run,
      validate,
    });
    assert.equal(first.rebuilt, true);
    assert.equal(builds, 1);
    assert.equal(JSON.parse(readFileSync(manifest, "utf8")).format, "sytui.style-manifest");
    assert.equal(JSON.parse(readFileSync(sourceMap, "utf8")).format, "sytui.style-source-map");
    const second = buildStyleBundle({
      root,
      output,
      metadata,
      manifest,
      sourceMap,
      cacheDirectory,
      scan,
      run,
      validate,
    });
    assert.equal(second.rebuilt, false);
    assert.equal(builds, 1);

    const third = buildStyleBundle({
      root,
      output,
      metadata,
      manifest,
      sourceMap,
      cacheDirectory,
      sourceGlobs: ["**/*.json"],
      scan,
      run,
      validate,
    });
    assert.equal(third.rebuilt, true);
    assert.equal(builds, 2);
    assert.notEqual(first.inputDigest, third.inputDigest);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("canonical inputs ignore generated compatibility data but scan authored Markdown", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-generated-doc-"));
  const output = join(root, "dist", "style-bundle.bin");
  const metadata = join(root, "dist", "style-bundle.json");
  const manifest = join(root, "dist", "style-bundle.manifest.json");
  const sourceMap = join(root, "dist", "style-bundle.map.json");
  const generatedPath = "docs/site/reference/tailwind-compatibility.md";
  const authoredPath = "docs/site/reference/tailwind-compatibility-authored.md";
  mkdirSync(join(root, "docs/site/reference"), { recursive: true });
  writeFileSync(join(root, generatedPath), 'const classes = "p-generated";\n');
  writeFileSync(join(root, authoredPath), 'const classes = "p-authored";\n');
  const scanned = [];
  const scan = ({ ignoreGlobs }) => {
    const files = [generatedPath, authoredPath]
      .filter((path) => !ignoreGlobs.includes(path))
      .map((path) => {
        const bytes = readFileSync(join(root, path));
        return {
          path,
          bytes: bytes.byteLength,
          digest: createHash("sha256").update(bytes).digest("hex").slice(0, 16),
        };
      });
    scanned.push({ ignoreGlobs, files });
    return {
      format: "sytui.style-scan",
      version: 1,
      inputIdentity: createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 16),
      dependencyIdentity: "1112131415161718",
      files,
      candidates: files.length,
      diagnostics: 0,
    };
  };
  try {
    buildStyleBundle({
      root,
      output,
      metadata,
      manifest,
      sourceMap,
      cacheDirectory: join(root, "cache"),
      scan,
      run: ({ output: path, scanManifest, metadata: metadataPath, ignoreGlobs }) => {
        writeJson(scanManifest, scan({ ignoreGlobs }));
        writeJson(metadataPath, fakeBundleMetadata());
        writeFileSync(path, validBundle());
      },
      validate: () => fakeBundleMetadata(),
    });
    assert.ok(scanned.length > 0);
    for (const snapshot of scanned) {
      assert.deepEqual(snapshot.ignoreGlobs, [generatedPath]);
      assert.deepEqual(
        snapshot.files.map((file) => file.path),
        [authoredPath],
      );
    }
    assert.deepEqual(JSON.parse(readFileSync(manifest, "utf8")).files, scanned.at(-1).files);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("repository source profile is stable, shared with builds, and overridable", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const temporary = mkdtempSync(join(tmpdir(), "sytui-style-profile-"));
  const profile = JSON.parse(
    readFileSync(new URL("../style-bundle.config.json", import.meta.url), "utf8"),
  );
  const received = [];
  const profiles = [];
  const ignores = [];
  const snapshot = (options) => {
    received.push(options.sourceGlobs);
    profiles.push(options.sourceProfile);
    ignores.push(options.ignoreGlobs);
    const scan = fakeScan(temporary, options.sourceGlobs);
    return options.sourceProfile === "sdk-style-v1" ? selectedScan() : scan;
  };
  const options = {
    root,
    output: join(temporary, "bundle.bin"),
    metadata: join(temporary, "bundle.json"),
    manifest: join(temporary, "bundle.manifest.json"),
    sourceMap: join(temporary, "bundle.map.json"),
    cacheDirectory: join(temporary, "cache"),
    scan: snapshot,
    run: (inputs) => {
      writeJson(inputs.scanManifest, snapshot(inputs));
      writeJson(inputs.metadata, fakeBundleMetadata());
      writeFileSync(inputs.output, validBundle());
    },
    validate: () => fakeBundleMetadata(),
  };
  try {
    const first = buildStyleBundle(options);
    const second = buildStyleBundle(options);
    assert.equal(first.rebuilt, true);
    assert.equal(second.rebuilt, false);
    assert.equal(first.inputDigest, second.inputDigest);
    const alias = join(temporary, "repository-parent-alias");
    const physicalRoot = realpathSync.native(root);
    symlinkSync(dirname(physicalRoot), alias, process.platform === "win32" ? "junction" : "dir");
    const aliased = buildStyleBundle({ ...options, root: join(alias, basename(physicalRoot)) });
    assert.equal(aliased.rebuilt, false);
    assert.equal(aliased.inputDigest, first.inputDigest);
    assert.ok(received.length >= 3);
    assert.ok(profiles.every((name) => name === "sdk-style-v1"));
    assert.ok(
      ignores.every(
        (patterns) => patterns.includes(".worktrees/**") && patterns.includes("site/**"),
      ),
    );
    for (const sources of received) assert.deepEqual(sources, profile.sourceGlobs);
    assert.deepEqual(profile.sourceGlobs, [
      "packages/sytui-ui/src/**",
      "packages/sytui/src/**",
      "examples/*/src/**",
    ]);
    for (const override of [
      { sourceGlobs: ["custom/**"] },
      { config: { sourceGlobs: ["custom/**"] } },
      { configPath: join(temporary, "custom.json") },
    ]) {
      writeJson(join(temporary, "custom.json"), { sourceGlobs: ["custom/**"] });
      const result = buildStyleBundle({ ...options, ...override });
      assert.notEqual(result.inputDigest, first.inputDigest);
      assert.deepEqual(received.at(-1), ["custom/**"]);
      assert.equal(profiles.at(-1), "lexical-v1");
      assert.equal(ignores.at(-1).includes(".worktrees/**"), false);
    }
    writeJson(join(temporary, "style-bundle.config.json"), profile);
    buildStyleBundle({ ...options, root: temporary });
    assert.deepEqual(received.at(-1), []);
  } finally {
    rmSync(temporary, { force: true, recursive: true });
  }
});

void test("serialized config forwards source, safelist, and blocklist inputs", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-config-"));
  const configPath = join(root, "style-config.json");
  const output = join(root, "dist", "style-bundle.bin");
  const metadata = join(root, "dist", "style-bundle.json");
  const manifest = join(root, "dist", "style-bundle.manifest.json");
  const sourceMap = join(root, "dist", "style-bundle.map.json");
  writeFileSync(join(root, "source.ts"), 'const classes = "p-1";\n');
  writeFileSync(
    configPath,
    JSON.stringify({
      content: { files: ["./**/*.ts"] },
      safelist: ["text-red-500", "bg-{blue,green}-500"],
      blocklist: ["p-1"],
    }),
  );
  let received;
  try {
    buildStyleBundle({
      root,
      configPath,
      output,
      metadata,
      manifest,
      sourceMap,
      cacheDirectory: join(root, "cache"),
      scan: (options) => {
        received = options;
        return fakeScan(root, options.sourceGlobs);
      },
      run: ({ output: path, scanManifest, metadata: metadataPath, ...options }) => {
        received = options;
        writeJson(scanManifest, fakeScan(root, options.sourceGlobs));
        writeJson(metadataPath, fakeBundleMetadata());
        writeFileSync(path, validBundle());
      },
      validate: () => fakeBundleMetadata(),
    });
    assert.deepEqual(received.sourceGlobs, ["**/*.ts"]);
    assert.deepEqual(received.safelist, ["text-red-500", "bg-{blue,green}-500"]);
    assert.deepEqual(received.blocklist, ["p-1"]);
    assert.deepEqual(JSON.parse(readFileSync(manifest, "utf8")).candidates, []);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects every output metadata path collision before scanning", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-output-collision-"));
  const output = join(root, "bundle.bin");
  const manifest = join(root, "bundle.manifest.json");
  const sourceMap = join(root, "bundle.map.json");
  let scans = 0;
  try {
    for (const collision of [output, manifest, sourceMap]) {
      assert.throws(
        () =>
          buildStyleBundle({
            root,
            output,
            metadata: collision,
            manifest,
            sourceMap,
            scan: () => {
              scans += 1;
              return fakeScan(root, []);
            },
          }),
        /distinct paths/u,
      );
    }
    assert.equal(scans, 0);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("orders generated source identities by canonical code units", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-order-"));
  const output = join(root, "bundle.bin");
  const metadata = join(root, "bundle.json");
  const manifest = join(root, "bundle.manifest.json");
  const sourceMap = join(root, "bundle.map.json");
  const snapshot = {
    format: "sytui.style-scan",
    version: 1,
    inputIdentity: "0102030405060708",
    dependencyIdentity: "1112131415161718",
    files: [],
    candidates: 2,
    diagnostics: 0,
    candidateRecords: [
      { file: "a.ts", span: [0, 3], source: "p-1", kind: "string" },
      { file: "Z.ts", span: [0, 3], source: "p-2", kind: "string" },
    ],
    dynamicSlots: [],
    diagnosticRecords: [],
  };
  try {
    buildStyleBundle({
      root,
      output,
      metadata,
      manifest,
      sourceMap,
      cacheDirectory: join(root, "cache"),
      scan: () => snapshot,
      run: ({ output: path, scanManifest, metadata: metadataPath }) => {
        writeJson(scanManifest, snapshot);
        writeJson(metadataPath, fakeBundleMetadata());
        writeFileSync(path, validBundle());
      },
      validate: () => fakeBundleMetadata(),
    });
    assert.deepEqual(JSON.parse(readFileSync(sourceMap, "utf8")).sources, ["Z.ts", "a.ts"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("changed scan snapshots retry instead of publishing a mixed bundle", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-build-"));
  const output = join(root, "dist", "style-bundle.bin");
  const metadata = join(root, "dist", "style-bundle.json");
  const cacheDirectory = join(root, "cache");
  const source = join(root, "source.ts");
  writeFileSync(source, 'const classes = "p-1";\n');
  let scans = 0;
  let builds = 0;
  const scan = ({ root: scanRoot, sourceGlobs }) => {
    scans += 1;
    if (scans === 2) writeFileSync(source, 'const classes = "p-2";\n');
    return fakeScan(scanRoot, sourceGlobs);
  };
  const run = ({ output: path, scanManifest, metadata: metadataPath, sourceGlobs }) => {
    builds += 1;
    writeJson(scanManifest, fakeScan(root, sourceGlobs));
    writeJson(metadataPath, fakeBundleMetadata());
    writeFileSync(path, validBundle());
  };
  try {
    const result = buildStyleBundle({
      root,
      output,
      metadata,
      cacheDirectory,
      scan,
      run,
      validate: () => fakeBundleMetadata(),
    });
    assert.equal(result.rebuilt, true);
    assert.equal(builds, 2);
    assert.equal(scans, 3);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("tampered and oversized artifacts fail closed", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-build-"));
  const output = join(root, "dist", "style-bundle.bin");
  const metadata = join(root, "dist", "style-bundle.json");
  const cacheDirectory = join(root, "cache");
  writeFileSync(join(root, "source.ts"), 'const classes = "p-1";\n');
  let builds = 0;
  const scan = ({ root: scanRoot, sourceGlobs }) => fakeScan(scanRoot, sourceGlobs);
  const run = ({ output: path, scanManifest, metadata: metadataPath, sourceGlobs }) => {
    builds += 1;
    writeJson(scanManifest, fakeScan(root, sourceGlobs));
    writeJson(metadataPath, fakeBundleMetadata());
    writeFileSync(path, validBundle());
  };
  try {
    const first = buildStyleBundle({
      root,
      output,
      metadata,
      cacheDirectory,
      scan,
      run,
      validate: () => fakeBundleMetadata(),
    });
    writeFileSync(
      join(cacheDirectory, `style-bundle-${first.inputDigest}.bin`),
      Buffer.from("bad"),
    );
    const second = buildStyleBundle({
      root,
      output,
      metadata,
      cacheDirectory,
      scan,
      run,
      validate: () => fakeBundleMetadata(),
    });
    assert.equal(second.rebuilt, true);
    assert.equal(builds, 2);

    assert.throws(
      () =>
        buildStyleBundle({
          root,
          output,
          metadata,
          cacheDirectory: join(root, "large-cache"),
          scan,
          run: ({ output: path, scanManifest, metadata: metadataPath, sourceGlobs }) => {
            writeJson(scanManifest, fakeScan(root, sourceGlobs));
            writeJson(metadataPath, fakeBundleMetadata());
            writeFileSync(path, Buffer.alloc(8 * 1024 * 1024 + 1));
          },
          validate: () => fakeBundleMetadata(),
        }),
      /exceeds 8388608 bytes/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("watch registration is bounded and closes cleanly", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-watch-"));
  let builds = 0;
  const registrations = new Map();
  try {
    writeFileSync(join(root, "source.ts"), 'const classes = "p-1";\n');
    const watcher = watchStyleBundle({
      root,
      scan: ({ root: scanRoot, sourceGlobs }) => fakeScan(scanRoot, sourceGlobs),
      run: ({ output: path, scanManifest, metadata: metadataPath, sourceGlobs }) => {
        builds += 1;
        writeJson(scanManifest, fakeScan(root, sourceGlobs));
        writeJson(metadataPath, fakeBundleMetadata());
        writeFileSync(path, validBundle());
      },
      validate: () => fakeBundleMetadata(),
      watchFactory: (directory, _options, listener) => {
        registrations.set(directory, listener);
        return { close: () => undefined };
      },
    });
    assert.ok(watcher.directoryCount <= 1_024);
    assert.equal(builds, 1);
    mkdirSync(join(root, "new-directory"));
    registrations.get(root)("rename", "new-directory");
    assert.ok(registrations.has(join(root, "new-directory")));
    watcher.close();
    watcher.close();
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("watch mode fails closed when directory coverage is incomplete", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-watch-limit-"));
  try {
    for (let index = 0; index <= 1_024; index += 1) {
      mkdirSync(join(root, `directory-${index}`));
    }
    assert.throws(
      () =>
        watchStyleBundle({
          root,
          run: () => undefined,
          validate: () => fakeBundleMetadata(),
          watchFactory: () => ({ close: () => undefined }),
        }),
      /coverage incomplete: watch directory limit exceeded/u,
    );
    const fileRoot = join(root, "not-a-directory");
    writeFileSync(fileRoot, "source");
    assert.throws(
      () =>
        watchStyleBundle({
          root: fileRoot,
          run: () => undefined,
          validate: () => fakeBundleMetadata(),
          watchFactory: () => ({ close: () => undefined }),
        }),
      /coverage incomplete: could not read watch directory/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

function fakeScan(root, sourceGlobs) {
  const files = readdirSync(root, { withFileTypes: true })
    .filter((entry) => {
      if (!entry.isFile()) return false;
      const extension = extname(entry.name);
      return sourceGlobs.length === 0
        ? extension === ".ts"
        : sourceGlobs.some((glob) => glob.endsWith(extension));
    })
    .toSorted((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    .map((entry) => {
      const bytes = readFileSync(join(root, entry.name));
      return {
        path: entry.name,
        bytes: bytes.byteLength,
        digest: createHash("sha256").update(bytes).digest("hex").slice(0, 16),
      };
    });
  const inputIdentity = createHash("sha256")
    .update(JSON.stringify(files))
    .digest("hex")
    .slice(0, 16);
  const dependencyIdentity = createHash("sha256")
    .update(JSON.stringify(sourceGlobs))
    .digest("hex")
    .slice(0, 16);
  return {
    format: "sytui.style-scan",
    version: 1,
    inputIdentity,
    dependencyIdentity,
    files,
    candidates: files.length,
    diagnostics: 0,
  };
}

function fakeBundleMetadata() {
  return {
    format: "sytui.style-bundle",
    revision: "0.2",
    bytes: 16,
    inputIdentity: "0102030405060708",
  };
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value)}\n`);
}

function validBundle() {
  const bytes = Buffer.from([0x53, 0x59, 0x54, 0x42, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  let checksum = 14_695_981_039_346_656_037n;
  for (const byte of bytes.subarray(0, -8)) {
    checksum = ((checksum ^ BigInt(byte)) * 1_099_511_628_211n) & 0xffff_ffff_ffff_ffffn;
  }
  bytes.writeBigUInt64LE(checksum, bytes.length - 8);
  return bytes;
}
