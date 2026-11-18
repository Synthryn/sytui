import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { buildPackages } from "../build/build-packages.mjs";
import {
  assertReleaseContract,
  assertNativeAggregateCandidate,
  assertSupportedReleaseHost,
  createReleaseEnvironment,
  releaseHelp,
  runReleaseCheck,
} from "./release-check.mjs";
import {
  refreshCargoLock,
  writeMinimalReleaseFixture,
  writeTrustedRustupFixture,
} from "./release-check-fixture.mjs";
import { writeAggregateCandidate } from "./release-check-fixture-aggregate.mjs";
import { assertRustLegalAssets } from "./release-rust-legal.mjs";
import {
  ROOT,
  NATIVE_CELL_MUTATIONS,
  changeAggregateDuringTests,
  aggregateSnapshot,
  releaseEnvironmentDirectories,
  withRustExecution,
} from "./release-check-test-support.mjs";
void test("requires authenticated pinned Rust execution for the release contract", () => {
  assert.throws(() => assertReleaseContract(), /authenticated pinned Rust execution/u);
});

void test("rejects a caller-injected Rust execution object", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    assert.throws(
      () =>
        assertReleaseContract(fixture, {
          rustExecution: { cargo: process.execPath, environment: {} },
        }),
      /authenticated pinned Rust execution/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects a package that is no longer private", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const manifestPath = join(fixture, "packages/sytui/package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    withRustExecution(fixture, (execution) => {
      manifest.private = false;
      writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
      assert.throws(
        () => assertReleaseContract(fixture, { rustExecution: execution }),
        /release sytui is publishable/u,
      );
    });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects an internal package dependency in the sole release package", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const manifestPath = join(fixture, "packages/sytui/package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies["@sytui/jsx"] = "0.0.0";
    const lockfilePath = join(fixture, "package-lock.json");
    const lockfile = JSON.parse(readFileSync(lockfilePath, "utf8"));
    lockfile.packages["packages/sytui"].dependencies["@sytui/jsx"] = "0.0.0";
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    writeFileSync(lockfilePath, `${JSON.stringify(lockfile)}\n`);
    withRustExecution(fixture, (execution) => {
      const check = () => assertReleaseContract(fixture, { rustExecution: execution });
      assert.throws(check, /declares internal package @sytui\/jsx/u);
    });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects metadata that lists a non-canonical release package", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const metadataPath = join(fixture, "packages/sytui/release-metadata.json");
    const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
    metadata.packageSet.packageNames = [...metadata.packageSet.packageNames, "@sytui/core"];
    writeFileSync(metadataPath, `${JSON.stringify(metadata)}\n`);
    withRustExecution(fixture, (execution) => {
      assert.throws(
        () => assertReleaseContract(fixture, { rustExecution: execution }),
        /package set is not/u,
      );
    });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects an unlisted package directory in the root package universe", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const rogue = join(fixture, "packages/rogue");
    mkdirSync(rogue, { recursive: true });
    cpSync(join(fixture, "packages/sytui/package.json"), join(rogue, "package.json"));
    const manifest = JSON.parse(readFileSync(join(rogue, "package.json"), "utf8"));
    manifest.name = "@example/rogue";
    writeFileSync(join(rogue, "package.json"), `${JSON.stringify(manifest)}\n`);
    withRustExecution(fixture, (execution) => {
      assert.throws(
        () => assertReleaseContract(fixture, { rustExecution: execution }),
        /package lockfile workspace records are not exact/u,
      );
    });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects altered legal assets and native fallback metadata", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    withRustExecution(fixture, (execution) => {
      const noticePath = join(fixture, "packages/sytui/THIRD-PARTY-NOTICES");
      writeFileSync(noticePath, "altered\n");
      assert.throws(
        () => assertReleaseContract(fixture, { rustExecution: execution }),
        /differs from canonical attribution/u,
      );

      cpSync(join(ROOT, "THIRD-PARTY-NOTICES"), noticePath);
      const configPath = join(fixture, "packages/sytui/native-artifacts.json");
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      config.install.fallback = true;
      writeFileSync(configPath, `${JSON.stringify(config)}\n`);
      assert.throws(
        () => assertReleaseContract(fixture, { rustExecution: execution }),
        /packaged-only/u,
      );
    });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects publishable or unlicensed Rust workspace members", () => {
  const fixture = writeMinimalReleaseFixture();
  const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-release-rust-legal-"));
  try {
    const execution = createReleaseEnvironment({ HOME: join(fixture, "home") }, fixture, {
      temporaryRoot,
    });
    try {
      const workspacePath = join(fixture, "Cargo.toml");
      const workspaceSource = readFileSync(workspacePath, "utf8");
      writeFileSync(workspacePath, workspaceSource.replace('license = "MIT"', 'license = "ISC"'));
      assert.throws(
        () => assertReleaseContract(fixture, { rustExecution: execution }),
        /Rust workspace license is not MIT/u,
      );
      writeFileSync(workspacePath, workspaceSource);

      const memberPath = join(fixture, "crates/sytui-napi/Cargo.toml");
      const memberSource = readFileSync(memberPath, "utf8");
      writeFileSync(memberPath, memberSource.replace("publish.workspace = true", "publish = true"));
      assert.throws(
        () => assertReleaseContract(fixture, { rustExecution: execution }),
        /sytui-napi is publishable/u,
      );
    } finally {
      execution.cleanup();
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true });
    rmSync(temporaryRoot, { force: true, recursive: true });
  }
});

void test("rejects a fixture missing a Rust workspace member", () => {
  for (const directoryName of ["sytui-frontend", "sytui-terminal"]) {
    const fixture = writeMinimalReleaseFixture();
    try {
      rmSync(join(fixture, `crates/${directoryName}/Cargo.toml`));
      withRustExecution(fixture, (execution) => {
        assert.throws(
          () => assertRustLegalAssets(fixture, execution),
          new RegExp(directoryName, "u"),
        );
      });
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  }
});

void test("derives effective Rust members from Cargo metadata", () => {
  const fixture = writeMinimalReleaseFixture();
  const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-release-rust-legal-"));
  try {
    const execution = createReleaseEnvironment({ HOME: join(fixture, "home") }, fixture, {
      temporaryRoot,
    });
    try {
      const workspacePath = join(fixture, "Cargo.toml");
      const workspaceSource = readFileSync(workspacePath, "utf8");
      writeFileSync(
        workspacePath,
        `[workspace.metadata.decoy]\nmembers = ["crates/not-a-member"]\n\n${workspaceSource}`,
      );
      assert.doesNotThrow(() => assertReleaseContract(fixture, { rustExecution: execution }));

      const implicitDirectory = join(fixture, "crates/sytui-implicit");
      mkdirSync(join(implicitDirectory, "src"), { recursive: true });
      writeFileSync(
        join(implicitDirectory, "Cargo.toml"),
        '[package]\nname = "sytui-implicit"\nversion = "0.0.0"\nlicense = "ISC"\npublish = false\n',
      );
      writeFileSync(join(implicitDirectory, "src/lib.rs"), "");
      writeFileSync(
        workspacePath,
        workspaceSource.replace(
          "[workspace.dependencies]\n",
          '$&sytui-implicit = { path = "crates/sytui-implicit" }\n',
        ),
      );
      const memberPath = join(fixture, "crates/sytui-napi/Cargo.toml");
      const memberSource = readFileSync(memberPath, "utf8");
      writeFileSync(
        memberPath,
        memberSource.replace(
          'sytui-native-session = { path = "../sytui-native-session", version = "0.0.0", features = ["napi"] }',
          "$&\nsytui-implicit = { workspace = true }",
        ),
      );
      refreshCargoLock(fixture);
      assert.throws(
        () => assertReleaseContract(fixture, { rustExecution: execution }),
        /sytui-implicit license is not MIT/u,
      );

      writeFileSync(
        join(implicitDirectory, "Cargo.toml"),
        '[package]\nname = "sytui-implicit"\nversion = "0.0.0"\nlicense = "MIT"\npublish = false\n',
      );
      assert.doesNotThrow(() => assertReleaseContract(fixture, { rustExecution: execution }));

      writeFileSync(
        join(implicitDirectory, "Cargo.toml"),
        '[package]\nname = "sytui-implicit"\nversion = "0.0.0"\nlicense = "MIT"\npublish = true\n',
      );
      assert.throws(
        () => assertReleaseContract(fixture, { rustExecution: execution }),
        /sytui-implicit is publishable/u,
      );
    } finally {
      execution.cleanup();
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true });
    rmSync(temporaryRoot, { force: true, recursive: true });
  }
});

void test("rejects an unlicensed workspace-excluded local path dependency", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const excludedDirectory = join(fixture, "crates/sytui-excluded");
    mkdirSync(join(excludedDirectory, "src"), { recursive: true });
    writeFileSync(
      join(excludedDirectory, "Cargo.toml"),
      '[package]\nname = "sytui-excluded"\nversion = "0.0.0"\nlicense = "ISC"\npublish = false\n',
    );
    writeFileSync(join(excludedDirectory, "src/lib.rs"), "");

    const workspacePath = join(fixture, "Cargo.toml");
    const workspaceSource = readFileSync(workspacePath, "utf8");
    writeFileSync(
      workspacePath,
      workspaceSource.replace(
        "[workspace]\n",
        '[workspace]\nexclude = ["crates/sytui-excluded"]\n',
      ),
    );
    const memberPath = join(fixture, "crates/sytui-napi/Cargo.toml");
    const memberSource = readFileSync(memberPath, "utf8");
    writeFileSync(
      memberPath,
      memberSource.replace(
        'sytui-native-session = { path = "../sytui-native-session", version = "0.0.0", features = ["napi"] }',
        '$&\nsytui-excluded = { path = "../sytui-excluded" }',
      ),
    );
    refreshCargoLock(fixture);
    withRustExecution(fixture, (execution) => {
      assert.throws(
        () => assertReleaseContract(fixture, { rustExecution: execution }),
        /sytui-excluded license is not MIT/u,
      );
    });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test(
  "rejects symlinked Rust manifests and target sources",
  { skip: process.platform === "win32" },
  () => {
    const cases = [
      [
        "workspace manifest",
        (fixture) => {
          const path = join(fixture, "Cargo.toml");
          const external = join(fixture, "outside-Cargo.toml");
          const source = readFileSync(path);
          writeFileSync(external, source);
          rmSync(path);
          symlinkSync(external, path);
        },
        /workspace manifest contains a symlink/u,
      ],
      [
        "member manifest",
        (fixture) => {
          const path = join(fixture, "crates/sytui-napi/Cargo.toml");
          const external = join(fixture, "outside-member-Cargo.toml");
          const source = readFileSync(path);
          writeFileSync(external, source);
          rmSync(path);
          symlinkSync(external, path);
        },
        /workspace Cargo target|workspace manifest contains a symlink|outside/u,
      ],
      [
        "target source",
        (fixture) => {
          const path = join(fixture, "crates/sytui-engine/src");
          const externalDirectory = mkdtempSync(join(tmpdir(), "sytui-rust-target-"));
          writeFileSync(join(externalDirectory, "lib.rs"), readFileSync(join(path, "lib.rs")));
          rmSync(path, { recursive: true });
          symlinkSync(externalDirectory, path);
          return () => rmSync(externalDirectory, { force: true, recursive: true });
        },
        /Cargo target .*source contains a symlink/u,
      ],
      [
        "build script",
        (fixture) => {
          const path = join(fixture, "crates/sytui-napi/build.rs");
          const externalDirectory = mkdtempSync(join(tmpdir(), "sytui-rust-build-"));
          const external = join(externalDirectory, "build.rs");
          writeFileSync(external, "fn main() {}\n");
          symlinkSync(external, path);
          const manifestPath = join(fixture, "crates/sytui-napi/Cargo.toml");
          const manifest = readFileSync(manifestPath, "utf8");
          writeFileSync(
            manifestPath,
            manifest.replace("[package]\n", '[package]\nbuild = "build.rs"\n'),
          );
          return () => rmSync(externalDirectory, { force: true, recursive: true });
        },
        /Cargo target .*source contains a symlink/u,
      ],
    ];
    for (const [label, prepare, expected] of cases) {
      const fixture = writeMinimalReleaseFixture();
      let cleanup;
      try {
        cleanup = prepare(fixture);
        withRustExecution(fixture, (execution) => {
          assert.throws(() => assertRustLegalAssets(fixture, execution), expected, label);
        });
      } finally {
        cleanup?.();
        rmSync(fixture, { force: true, recursive: true });
      }
    }
  },
);

void test("dry-run executes validation gates and never a publish command", () => {
  const fixture = writeMinimalReleaseFixture();
  const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-release-environment-"));
  try {
    const temporaryBefore = releaseEnvironmentDirectories(temporaryRoot);
    const before = aggregateSnapshot(fixture);
    const calls = [];
    runReleaseCheck({
      root: fixture,
      publishDryRun: true,
      temporaryRoot,
      execute(command, args, root, label, environment) {
        calls.push({ command, args, root, label, environment });
      },
    });
    assert.equal(calls.length, 11);
    assert.deepEqual(calls[0]?.args, [
      join(fixture, "packages/sytui/scripts/native-provenance.mjs"),
      "--verify-all",
    ]);
    assert.deepEqual(calls[2]?.args, ["run", "knip"]);
    assert.deepEqual(calls[3]?.args, ["run", "build:typescript"]);
    assert.equal(
      calls.some(({ args }) => args.includes("build")),
      false,
    );
    assert.equal(
      calls.some(({ args }) => args.includes("publish")),
      false,
    );
    assert.equal(
      calls.some(({ args }) => args.includes("install")),
      false,
    );
    const environment = calls[0]?.environment;
    assert.equal(environment?.SOURCE_DATE_EPOCH, "0");
    assert.equal(environment?.SYTUI_NATIVE_VERIFY_REPRODUCIBLE, "1");
    assert.equal(environment?.CARGO_NET_OFFLINE, "false");
    assert.equal(environment?.npm_config_offline, "true");
    assert.equal(environment?.npm_config_registry, "http://127.0.0.1:9/");
    assert.equal(environment?.SYTUI_TEST_RELEASE_SECRET, undefined);
    assert.equal(environment?.RUSTUP_HOME.startsWith(fixture), true);
    assert.notEqual(environment?.HOME, process.env.HOME);
    assert.equal(environment?.HOME.startsWith(temporaryRoot), true);
    assert.equal(environment?.USERPROFILE, environment?.HOME);
    assert.equal(environment?.GIT_CONFIG_NOSYSTEM, "1");
    assert.equal(environment?.GIT_NO_REPLACE_OBJECTS, "1");
    assert.equal(environment?.GIT_TERMINAL_PROMPT, "0");
    assert.equal(environment?.GIT_CONFIG_COUNT, "2");
    assert.equal(environment?.GIT_CONFIG_KEY_0, "credential.helper");
    assert.equal(environment?.GIT_CONFIG_VALUE_0, "");
    assert.equal(environment?.GIT_CONFIG_KEY_1, "http.extraheader");
    assert.equal(environment?.GIT_CONFIG_VALUE_1, "");
    const urlMatch = spawnSync(
      "git",
      ["config", "--get-urlmatch", "http.extraheader", "https://github.invalid"],
      { cwd: fixture, env: environment, encoding: "utf8" },
    );
    assert.equal(urlMatch.status, 0, urlMatch.stderr);
    assert.equal(urlMatch.stdout.trim(), "");
    assert.deepEqual(aggregateSnapshot(fixture), before);
    assert.deepEqual(releaseEnvironmentDirectories(temporaryRoot), temporaryBefore);
    assert.equal(calls.at(-1)?.label, "native provenance (final)");
    assert.deepEqual(
      calls.slice(1, -1).map(({ args }) => args),
      [
        ["run", "check:dependencies"],
        ["run", "knip"],
        ["run", "build:typescript"],
        ["run", "typecheck"],
        ["run", "lint"],
        ["run", "format:check"],
        ["run", "test"],
        ["run", "pack"],
        ["run", "check:rust"],
      ],
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
    rmSync(temporaryRoot, { force: true, recursive: true });
  }
});

void test("documents and enforces the fail-closed Windows release policy", () => {
  assert.throws(
    () => assertSupportedReleaseHost("win32"),
    /does not support Windows until MSVC and Windows SDK validation is available/u,
  );
  assert.match(releaseHelp(), /Windows fails closed until its MSVC\/SDK environment is validated/u);
});

void test(
  "uses an isolated online Cargo home and preserves proxy and certificate settings",
  { skip: process.platform === "win32" },
  () => {
    const fixture = mkdtempSync(join(tmpdir(), "sytui-release-rustup-"));
    const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-release-environment-"));
    const callerCargoHome = join(fixture, "caller-cargo");
    const cargoBin = join(fixture, "bin");
    const cargoPath = join(cargoBin, "cargo");
    try {
      cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
      cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
      const { binDirectory: pinnedBin, rustupHome } = writeTrustedRustupFixture(fixture);
      mkdirSync(callerCargoHome, { recursive: true });
      mkdirSync(cargoBin, { recursive: true });
      writeFileSync(join(callerCargoHome, "config.toml"), "[net]\noffline = true\n");
      writeFileSync(cargoPath, `#!${process.execPath}\nprocess.stdout.write("caller cargo\n");\n`);
      chmodSync(cargoPath, 0o755);
      const execution = createReleaseEnvironment(
        {
          CARGO_HOME: callerCargoHome,
          CARGO_HTTP_CAINFO: "/etc/ssl/cargo.pem",
          CARGO_NET_OFFLINE: "true",
          HTTPS_PROXY: "https://proxy.example.test:8443",
          HOME: join(fixture, "home"),
          NO_PROXY: "cargo.example.test",
          PATH: cargoBin,
          RUSTUP_HOME: join(fixture, "untrusted-rustup"),
          SSL_CERT_FILE: "/etc/ssl/cert.pem",
        },
        fixture,
        { temporaryRoot },
      );
      try {
        assert.equal(execution.environment.RUSTUP_HOME, rustupHome);
        assert.equal(execution.environment.RUSTUP_TOOLCHAIN, "1.97.0");
        assert.notEqual(execution.environment.CARGO_HOME, callerCargoHome);
        assert.equal(execution.environment.CARGO_NET_OFFLINE, "false");
        assert.equal(execution.environment.CARGO_HTTP_CAINFO, "/etc/ssl/cargo.pem");
        assert.equal(execution.environment.HTTPS_PROXY, "https://proxy.example.test:8443");
        assert.equal(execution.environment.SSL_CERT_FILE, "/etc/ssl/cert.pem");
        assert.equal(execution.environment.NO_PROXY, "127.0.0.1,localhost,cargo.example.test");
        assert.equal(execution.environment.PATH.split(delimiter)[0], dirname(execution.cargo));
        assert.notEqual(dirname(execution.cargo), pinnedBin);
        assert.equal(execution.cargo.startsWith(temporaryRoot), true);
        assert.equal(execution.environment.PATH.includes(cargoBin), false);
        assert.equal(existsSync(join(execution.environment.CARGO_HOME, "config.toml")), false);
        const result = spawnSync("cargo", ["--version"], {
          cwd: ROOT,
          env: execution.environment,
          encoding: "utf8",
        });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, "cargo 1.97.0 (fixture)\n");
      } finally {
        execution.cleanup();
      }
    } finally {
      rmSync(fixture, { force: true, recursive: true });
      rmSync(temporaryRoot, { force: true, recursive: true });
    }
  },
);

void test(
  "rejects repository and ancestor Cargo source replacement configuration",
  { skip: process.platform === "win32" },
  () => {
    const fixture = mkdtempSync(join(tmpdir(), "sytui-release-cargo-config-"));
    const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-release-environment-"));
    const repository = join(fixture, "repository");
    const before = releaseEnvironmentDirectories(temporaryRoot);
    mkdirSync(repository, { recursive: true });
    try {
      cpSync(join(ROOT, "rust-toolchain.toml"), join(repository, "rust-toolchain.toml"));
      cpSync(join(ROOT, "release-toolchain.json"), join(repository, "release-toolchain.json"));
      writeTrustedRustupFixture(repository);
      for (const [label, path] of [
        ["repository config.toml", join(repository, ".cargo", "config.toml")],
        ["repository config", join(repository, ".cargo", "config")],
        ["ancestor config.toml", join(fixture, ".cargo", "config.toml")],
        ["ancestor config", join(fixture, ".cargo", "config")],
      ]) {
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(
          path,
          '[source.crates-io]\nreplace-with = "fixture-mirror"\n[source.fixture-mirror]\nregistry = "https://mirror.example.test/index"\n',
        );
        assert.throws(
          () =>
            createReleaseEnvironment(
              { HOME: join(fixture, "home"), PATH: join(fixture, "bin") },
              repository,
              { temporaryRoot },
            ),
          /Cargo configuration must be absent for a reproducible native build/u,
          label,
        );
        rmSync(path);
      }
      assert.deepEqual(releaseEnvironmentDirectories(temporaryRoot), before);
    } finally {
      rmSync(fixture, { force: true, recursive: true });
      rmSync(temporaryRoot, { force: true, recursive: true });
    }
  },
);

void test("builds a clean dependency-driven TypeScript package closure", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const nativeBefore = aggregateSnapshot(fixture);
    const staleOutput = join(fixture, "packages/sytui/dist/stale.js");
    mkdirSync(join(staleOutput, ".."), { recursive: true });
    writeFileSync(staleOutput, "stale\n");
    const calls = [];
    buildPackages({
      root: fixture,
      script: "build:typescript",
      execute(details) {
        calls.push(details);
      },
    });
    assert.deepEqual(
      calls.map(({ name }) => name),
      ["sytui"],
    );
    assert.equal(calls.find(({ name }) => name === "sytui")?.script, "build:typescript");
    assert.equal(existsSync(staleOutput), false);
    assert.deepEqual(aggregateSnapshot(fixture), nativeBefore);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("cleans showcase TypeScript output before the package build gate", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const showcaseDirectory = join(fixture, "showcase");
    const staleOutput = join(showcaseDirectory, "dist", "stale.js");
    mkdirSync(join(staleOutput, ".."), { recursive: true });
    writeFileSync(join(showcaseDirectory, "package.json"), '{"name":"sytui-showcase"}\n');
    writeFileSync(staleOutput, "stale\n");
    buildPackages({ root: fixture, script: "build:typescript", execute() {} });
    assert.equal(existsSync(staleOutput), false);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test(
  "fails closed on external TypeScript output symlinks without deleting their targets",
  { skip: process.platform === "win32" },
  () => {
    const fixture = writeMinimalReleaseFixture();
    const packageDirectory = join(fixture, "packages/sytui");
    const externalDirectory = mkdtempSync(join(tmpdir(), "sytui-release-external-output-"));
    const externalMarker = join(externalDirectory, "keep.txt");
    try {
      writeFileSync(externalMarker, "keep\n");
      rmSync(join(packageDirectory, "dist"), { force: true, recursive: true });
      symlinkSync(externalDirectory, join(packageDirectory, "dist"), "dir");
      assert.throws(
        () =>
          buildPackages({
            root: fixture,
            script: "build:typescript",
            execute() {},
          }),
        /package output directory must be a real directory/u,
      );
      assert.equal(existsSync(externalMarker), true);
    } finally {
      rmSync(fixture, { force: true, recursive: true });
      rmSync(externalDirectory, { force: true, recursive: true });
    }
  },
);

void test(
  "rejects an off-pin or no-op Rust executable",
  { skip: process.platform === "win32" },
  () => {
    for (const [label, cargoOutput] of [
      ["off-pin", "cargo 9.99.9 (fixture)\n"],
      ["no-op", ""],
    ]) {
      const fixture = mkdtempSync(join(tmpdir(), `sytui-release-rust-${label}-`));
      const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-release-environment-"));
      const before = releaseEnvironmentDirectories(temporaryRoot);
      try {
        writeFileSync(
          join(fixture, "rust-toolchain.toml"),
          '[toolchain]\nchannel = "1.97.0"\nprofile = "minimal"\ncomponents = ["rustfmt", "clippy"]\n',
        );
        cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
        cpSync(join(ROOT, "Cargo.lock"), join(fixture, "Cargo.lock"));
        writeTrustedRustupFixture(fixture, cargoOutput);
        assert.throws(
          () =>
            createReleaseEnvironment(
              {
                HOME: join(fixture, "home"),
                PATH: join(fixture, "caller-bin"),
                RUSTUP_HOME: join(fixture, "untrusted-rustup"),
                RUSTUP_TOOLCHAIN: "global-default",
              },
              fixture,
              { temporaryRoot },
            ),
          /pinned cargo (?:executable digest is not trusted|is off the repository toolchain|did not report its identity)/u,
          label,
        );
        assert.deepEqual(releaseEnvironmentDirectories(temporaryRoot), before, label);
      } finally {
        rmSync(fixture, { force: true, recursive: true });
        rmSync(temporaryRoot, { force: true, recursive: true });
      }
    }
  },
);

void test(
  "rejects modified formatter, linter, compiler-driver, and sysroot components",
  { skip: process.platform === "win32" },
  () => {
    const labels = [
      "cargoFmt",
      "cargoClippy",
      "clippyDriver",
      "rustcDriver",
      "rustdoc",
      "rustfmt",
      "sysroot",
    ];
    for (const label of labels) {
      const fixture = mkdtempSync(join(tmpdir(), `sytui-release-rust-component-${label}-`));
      const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-release-environment-"));
      const before = releaseEnvironmentDirectories(temporaryRoot);
      try {
        writeFileSync(
          join(fixture, "rust-toolchain.toml"),
          '[toolchain]\nchannel = "1.97.0"\nprofile = "minimal"\ncomponents = ["rustfmt", "clippy"]\n',
        );
        cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
        cpSync(join(ROOT, "Cargo.lock"), join(fixture, "Cargo.lock"));
        const { components } = writeTrustedRustupFixture(fixture);
        appendFileSync(components[label], "tampered\n");
        assert.throws(
          () =>
            createReleaseEnvironment(
              {
                HOME: join(fixture, "home"),
                RUSTUP_HOME: join(fixture, "untrusted-rustup"),
              },
              fixture,
              { temporaryRoot },
            ),
          /Rust toolchain tree digest is not trusted/u,
          label,
        );
        assert.deepEqual(releaseEnvironmentDirectories(temporaryRoot), before, label);
      } finally {
        rmSync(fixture, { force: true, recursive: true });
        rmSync(temporaryRoot, { force: true, recursive: true });
      }
    }
  },
);

void test("rejects an invalid repository Rust toolchain pin", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-release-rust-pin-"));
  try {
    writeFileSync(
      join(fixture, "rust-toolchain.toml"),
      '[toolchain]\nchannel = "not a valid toolchain"\n',
    );
    assert.throws(
      () => createReleaseEnvironment({}, fixture),
      /repository Rust toolchain pin is invalid/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects aggregate native cell additions, removals, and substitutions", () => {
  for (const [label, mutate] of NATIVE_CELL_MUTATIONS) {
    const fixture = writeMinimalReleaseFixture();
    try {
      const manifestPath = join(fixture, "packages/sytui/dist/native/manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.cells = mutate(manifest.cells);
      writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
      assert.throws(
        () => assertNativeAggregateCandidate(fixture),
        /manifest declarations cells is not/u,
        label,
      );
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  }
});

void test("rejects native cell config changes instead of deriving a new release matrix", () => {
  for (const [label, mutate] of NATIVE_CELL_MUTATIONS) {
    const fixture = writeMinimalReleaseFixture();
    try {
      withRustExecution(fixture, (execution) => {
        const configPath = join(fixture, "packages/sytui/native-artifacts.json");
        const config = JSON.parse(readFileSync(configPath, "utf8"));
        config.cells = mutate(config.cells);
        writeFileSync(configPath, `${JSON.stringify(config)}\n`);
        assert.throws(
          () => assertReleaseContract(fixture, { rustExecution: execution }),
          /native artifact cells is not/u,
          label,
        );
      });
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  }
});

void test("fails when a child gate changes an aggregate file", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    assert.throws(
      () =>
        runReleaseCheck({
          root: fixture,
          execute: changeAggregateDuringTests.bind(null, fixture),
        }),
      /aggregate changed while the gate was running/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("requires a complete aggregate candidate before executing the gate", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const manifestPath = join(fixture, "packages/sytui/dist/native/manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.aggregate = false;
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    assert.throws(
      () => runReleaseCheck({ root: fixture, execute() {} }),
      /candidate must be an aggregate/u,
    );

    writeAggregateCandidate(fixture);
    rmSync(join(fixture, "packages/sytui/dist/native/sytui-napi-win32-x64.node"));
    assert.throws(() => assertNativeAggregateCandidate(fixture), /win32-x64 artifact is missing/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
