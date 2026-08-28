import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildPackages, packageBuildOrder } from "./build-packages.mjs";
import {
  assertReleaseContract,
  assertPlan,
  assertCleanReleaseSource,
  assertNativeAggregateCandidate,
  assertSupportedReleaseHost,
  createReleaseEnvironment,
  parseArguments,
  releaseHelp,
  runReleaseCheck,
} from "./release-check.mjs";
import { CANONICAL_FINDING_ROWS, RELEASE_TASK_IDS } from "./plan-validator.mjs";

const ROOT = resolve(import.meta.dirname, "..");

function writeMinimalPlan(fixture) {
  const tasks = RELEASE_TASK_IDS.map((id, index) => {
    return `### [${id}] Fixture task ${String(index + 1)}\n\n- **Status:** Complete\n- **Depends on:** None\n`;
  });
  const findings = [
    "| Findings | Final disposition | Owning tasks |",
    "| --- | --- | --- |",
    ...CANONICAL_FINDING_ROWS.map((row) => `| ${row.join(" | ")} |`),
  ];
  writeFileSync(join(fixture, "PLAN.md"), `${tasks.join("\n")}\n${findings.join("\n")}\n`);
}

function writeMinimalReleaseFixture() {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-release-check-"));
  mkdirSync(join(fixture, "packages"), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(fixture, "package.json"));
  cpSync(join(ROOT, ".gitignore"), join(fixture, ".gitignore"));
  for (const file of ["LICENSE", "THIRD-PARTY-NOTICES"]) {
    cpSync(join(ROOT, file), join(fixture, file));
  }
  cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
  cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
  cpSync(join(ROOT, "Cargo.lock"), join(fixture, "Cargo.lock"));
  cpSync(
    join(ROOT, "packages/sytui/release-metadata.json"),
    join(fixture, "packages/sytui/release-metadata.json"),
  );
  cpSync(
    join(ROOT, "packages/sytui-host-node/native-artifacts.json"),
    join(fixture, "packages/sytui-host-node/native-artifacts.json"),
  );
  writeMinimalPlan(fixture);
  for (const entry of Object.values(readPackageDirectories())) {
    const target = join(fixture, "packages", entry.directoryName);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "package.json"), `${JSON.stringify(entry.manifest)}\n`);
    cpSync(join(ROOT, `packages/${entry.directoryName}/LICENSE`), join(target, "LICENSE"));
    cpSync(
      join(ROOT, `packages/${entry.directoryName}/THIRD-PARTY-NOTICES`),
      join(target, "THIRD-PARTY-NOTICES"),
    );
  }
  writeAggregateCandidate(fixture);
  initializeGitFixture(fixture);
  return fixture;
}

function initializeGitFixture(fixture) {
  for (const args of [
    ["init", "--quiet"],
    ["add", "--all"],
    [
      "-c",
      "user.name=SyTUI release fixture",
      "-c",
      "user.email=release-fixture@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "fixture",
    ],
  ]) {
    runFixtureGit(fixture, args);
  }
}

function runFixtureGit(fixture, args, environment = process.env) {
  const result = spawnSync("git", args, {
    cwd: fixture,
    env: environment,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function writeAggregateCandidate(fixture) {
  const config = JSON.parse(
    readFileSync(join(fixture, "packages/sytui-host-node/native-artifacts.json"), "utf8"),
  );
  const packageRoot = join(fixture, "packages/sytui-host-node");
  const outputDirectory = join(packageRoot, config.artifactDirectory);
  mkdirSync(outputDirectory, { recursive: true });
  const reproducibility = {
    sourceDateEpoch: "0",
    incremental: false,
    pathRemapPrefix: "/sytui",
    rebuild: { checked: true, sha256: "a".repeat(64) },
  };
  const build = {
    sourceDateEpoch: "0",
    incremental: false,
  };
  const artifacts = [];
  const checksums = [];
  const provenanceCells = [];
  for (const cell of config.cells) {
    const artifactPath = join(packageRoot, cell.artifact);
    const attestationPath = join(packageRoot, cell.attestation);
    const bytes = Buffer.from(cell.id);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    mkdirSync(join(packageRoot, "dist/native"), { recursive: true });
    writeFileSync(artifactPath, bytes);
    writeFileSync(`${artifactPath}.sha256`, `${sha256}  ${cell.artifact}\n`);
    writeFileSync(attestationPath, `${JSON.stringify({ reproducibility, build })}\n`);
    artifacts.push({
      cell: cell.id,
      target: cell.target,
      artifact: cell.artifact,
      attestation: cell.attestation,
      sha256,
      bytes: bytes.byteLength,
      available: true,
    });
    checksums.push({
      cell: cell.id,
      target: cell.target,
      artifact: cell.artifact,
      sha256,
      bytes: bytes.byteLength,
      available: true,
    });
    provenanceCells.push({
      cell: cell.id,
      target: cell.target,
      attestation: cell.attestation,
      artifact: { path: cell.artifact, sha256, bytes: bytes.byteLength },
      reproducibility,
      build,
    });
  }
  writeFileSync(
    join(outputDirectory, "manifest.json"),
    `${JSON.stringify({
      schemaVersion: config.schemaVersion,
      packageName: config.packageName,
      crate: config.crate,
      runtimeAbi: config.runtimeAbi,
      artifactDirectory: config.artifactDirectory,
      compatibilityArtifact: config.compatibilityArtifact,
      install: config.install,
      aggregate: true,
      cells: config.cells,
      artifacts,
    })}\n`,
  );
  writeFileSync(
    join(outputDirectory, "checksums.json"),
    `${JSON.stringify({ schemaVersion: config.schemaVersion, algorithm: "sha256", cells: checksums })}\n`,
  );
  writeFileSync(
    join(outputDirectory, "provenance.json"),
    `${JSON.stringify({
      schemaVersion: config.schemaVersion,
      packageName: config.packageName,
      crate: config.crate,
      runtimeAbi: config.runtimeAbi,
      aggregate: true,
      cell: config.cells[0].id,
      target: config.cells[0].target,
      profile: "release",
      reproducibility,
      cells: provenanceCells,
      install: config.install,
    })}\n`,
  );
  writeFileSync(join(outputDirectory, "provenance-attestation.json"), "aggregate\n");
}

function aggregateSnapshot(fixture) {
  const outputDirectory = join(fixture, "packages/sytui-host-node/dist/native");
  return new Map(
    readdirSync(outputDirectory, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => [entry.name, readFileSync(join(outputDirectory, entry.name))]),
  );
}

function readPackageDirectories() {
  const metadata = JSON.parse(
    readFileSync(join(ROOT, "packages/sytui/release-metadata.json"), "utf8"),
  );
  return Object.fromEntries(
    metadata.packageSet.packageNames.map((name) => {
      const directoryName = name === "sytui" ? "sytui" : name.replace("@sytui/", "sytui-");
      return [
        name,
        {
          directoryName,
          manifest: JSON.parse(
            readFileSync(join(ROOT, `packages/${directoryName}/package.json`), "utf8"),
          ),
        },
      ];
    }),
  );
}

function releaseEnvironmentDirectories(temporaryRoot) {
  return new Set(
    readdirSync(temporaryRoot).filter((name) => name.startsWith("sytui-release-check-")),
  );
}

function hostTarget() {
  if (process.platform === "darwin") {
    return process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  }
  if (process.platform === "linux") {
    const libc =
      typeof process.report?.getReport === "function" &&
      typeof process.report.getReport().header?.glibcVersionRuntime !== "string"
        ? "musl"
        : "gnu";
    return `${process.arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-${libc}`;
  }
  throw new Error(`unsupported test host: ${process.platform}/${process.arch}`);
}

function fixtureToolchainTreeSha256(directory) {
  const hash = createHash("sha256");
  function visit(path, relativePath) {
    const normalizedPath = relativePath.replaceAll("\\", "/");
    hash.update(`directory\0${normalizedPath}\0`);
    for (const entry of readdirSync(path, { withFileTypes: true }).toSorted((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const entryPath = join(path, entry.name);
      const entryRelativePath = join(relativePath, entry.name);
      if (entry.isDirectory()) {
        visit(entryPath, entryRelativePath);
        continue;
      }
      assert.equal(entry.isFile(), true);
      hash.update(`file\0${entryRelativePath.replaceAll("\\", "/")}\0`);
      hash.update(createHash("sha256").update(readFileSync(entryPath)).digest("hex"));
      hash.update("\0");
    }
  }
  visit(directory, ".");
  return hash.digest("hex");
}

function writeTrustedRustupFixture(fixture, cargoOutput = "cargo 1.85.0 (fixture)\n") {
  const target = hostTarget();
  const channel = "1.85.0";
  const rustupHome = join(fixture, ".rustup");
  const toolchainDirectory = join(rustupHome, "toolchains", `${channel}-${target}`);
  const binDirectory = join(toolchainDirectory, "bin");
  const rustlibDirectory = join(toolchainDirectory, "lib", "rustlib");
  const targetSysrootDirectory = join(rustlibDirectory, target, "lib");
  mkdirSync(binDirectory, { recursive: true });
  mkdirSync(targetSysrootDirectory, { recursive: true });
  const suffix = process.platform === "win32" ? ".exe" : "";
  const dynamicSuffix = process.platform === "darwin" ? ".dylib" : ".so";
  const cargo = join(binDirectory, `cargo${suffix}`);
  const rustc = join(binDirectory, `rustc${suffix}`);
  const rustdoc = join(binDirectory, `rustdoc${suffix}`);
  const cargoFmt = join(binDirectory, `cargo-fmt${suffix}`);
  const rustfmt = join(binDirectory, `rustfmt${suffix}`);
  const cargoClippy = join(binDirectory, `cargo-clippy${suffix}`);
  const clippyDriver = join(binDirectory, `clippy-driver${suffix}`);
  const rustcDriver = join(toolchainDirectory, "lib", `librustc_driver-fixture${dynamicSuffix}`);
  const sysroot = join(targetSysrootDirectory, "libstd-fixture.rlib");
  writeFileSync(
    cargo,
    `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(cargoOutput)});\n`,
  );
  writeFileSync(
    rustc,
    `#!${process.execPath}\nprocess.stdout.write("rustc 1.85.0 (fixture)\\n");\n`,
  );
  for (const executable of [rustdoc, cargoFmt, rustfmt, cargoClippy, clippyDriver]) {
    writeFileSync(
      executable,
      `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(`${executable.split("/").at(-1)} 1.85.0 (fixture)\n`)});\n`,
    );
  }
  writeFileSync(rustcDriver, "rustc driver fixture\n");
  writeFileSync(sysroot, "rust std fixture\n");
  if (process.platform !== "win32") {
    for (const executable of [
      cargo,
      rustc,
      rustdoc,
      cargoFmt,
      rustfmt,
      cargoClippy,
      clippyDriver,
    ]) {
      chmodSync(executable, 0o755);
    }
  }
  writeFileSync(join(rustlibDirectory, `manifest-cargo-${target}`), `file:bin/cargo${suffix}\n`);
  writeFileSync(
    join(rustlibDirectory, `manifest-rustc-${target}`),
    `file:bin/rustc${suffix}\nfile:bin/rustdoc${suffix}\nfile:lib/${rustcDriver.split("/").at(-1)}\n`,
  );
  writeFileSync(
    join(rustlibDirectory, `manifest-rustfmt-preview-${target}`),
    `file:bin/cargo-fmt${suffix}\nfile:bin/rustfmt${suffix}\n`,
  );
  writeFileSync(
    join(rustlibDirectory, `manifest-clippy-preview-${target}`),
    `file:bin/cargo-clippy${suffix}\nfile:bin/clippy-driver${suffix}\n`,
  );
  writeFileSync(
    join(rustlibDirectory, `manifest-rust-std-${target}`),
    `file:lib/rustlib/${target}/lib/${sysroot.split("/").at(-1)}\n`,
  );
  mkdirSync(join(rustupHome, "update-hashes"), { recursive: true });
  const provenancePath = join(fixture, "release-toolchain.json");
  const provenance = JSON.parse(readFileSync(provenancePath, "utf8"));
  provenance.rustupHome = "root";
  provenance.toolchains[target] = {
    cargoSha256: createHash("sha256").update(readFileSync(cargo)).digest("hex"),
    rustcSha256: createHash("sha256").update(readFileSync(rustc)).digest("hex"),
    toolchainTreeSha256: fixtureToolchainTreeSha256(toolchainDirectory),
  };
  writeFileSync(provenancePath, `${JSON.stringify(provenance)}\n`);
  writeFileSync(
    join(rustupHome, "update-hashes", `${channel}-${target}`),
    `${provenance.channelManifestSha256.slice(0, 20)}\n`,
  );
  return {
    binDirectory,
    cargo,
    rustc,
    rustupHome,
    target,
    toolchainDirectory,
    components: { cargoFmt, cargoClippy, clippyDriver, rustcDriver, rustdoc, rustfmt, sysroot },
  };
}

void test("validates the checked-in release contract", () => {
  const result = assertReleaseContract();
  assert.equal(result.version, "0.0.0");
  assert.equal(result.channel, "incubation-alpha");
  assert.equal(result.packageNames.length, 11);
  assert.equal(result.nativeCells, 8);
});

void test("rejects a package that is no longer private", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const manifestPath = join(fixture, "packages/sytui/package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.private = false;
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    assert.throws(() => assertReleaseContract(fixture), /release sytui is publishable/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects an exact internal pin that drifts", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const manifestPath = join(fixture, "packages/sytui/package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies["@sytui/core"] = "^0.0.0";
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    assert.throws(() => assertReleaseContract(fixture), /pin is not exact/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects a package omitted from the release closure", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    rmSync(join(fixture, "packages/sytui-core"), { force: true, recursive: true });
    assert.throws(() => assertReleaseContract(fixture), /package set is not/u);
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
    assert.throws(() => assertReleaseContract(fixture), /package set is not/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects altered legal assets and native fallback metadata", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const noticePath = join(fixture, "packages/sytui/THIRD-PARTY-NOTICES");
    writeFileSync(noticePath, "altered\n");
    assert.throws(() => assertReleaseContract(fixture), /differs from the source notice/u);

    cpSync(join(ROOT, "packages/sytui/THIRD-PARTY-NOTICES"), noticePath);
    const configPath = join(fixture, "packages/sytui-host-node/native-artifacts.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.install.fallback = true;
    writeFileSync(configPath, `${JSON.stringify(config)}\n`);
    assert.throws(() => assertReleaseContract(fixture), /packaged-only/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("parses only the documented command modes", () => {
  assert.deepEqual(parseArguments([]), { help: false, publishDryRun: false });
  assert.deepEqual(parseArguments(["--publish-dry-run"]), { help: false, publishDryRun: true });
  assert.deepEqual(parseArguments(["--help"]), { help: true, publishDryRun: false });
  assert.deepEqual(parseArguments(["--publish-dry-run", "--help"]), {
    help: true,
    publishDryRun: true,
  });
  assert.throws(() => parseArguments(["--network"]), /unknown release option/u);
  assert.match(releaseHelp(), /never publishes and forces npm registry requests offline/u);
});

void test("requires a clean source worktree and permits only declared generated output", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const candidate = assertCleanReleaseSource(fixture);
    assert.match(candidate.revision, /^[0-9a-f]{40}$/u);
    assert.match(candidate.tree, /^[0-9a-f]{40}$/u);

    const generatedOutput = join(fixture, "packages/sytui/dist/generated.js");
    mkdirSync(join(generatedOutput, ".."), { recursive: true });
    writeFileSync(generatedOutput, "generated\n");
    assert.doesNotThrow(() => assertCleanReleaseSource(fixture, candidate));

    for (const file of ["AGENTS.md", "PLAN.md"]) {
      writeFileSync(join(fixture, file), `private ${file}\n`);
      assert.doesNotThrow(() => assertCleanReleaseSource(fixture, candidate));
    }

    const packagePath = join(fixture, "package.json");
    const packageBytes = readFileSync(packagePath);
    writeFileSync(packagePath, Buffer.concat([packageBytes, Buffer.from("\n")]));
    let childCalls = 0;
    assert.throws(
      () =>
        runReleaseCheck({
          root: fixture,
          execute() {
            childCalls += 1;
          },
        }),
      /release source\/worktree is dirty or untracked/u,
    );
    assert.equal(childCalls, 0);
    writeFileSync(packagePath, packageBytes);

    const ignoredNonOutput = join(fixture, "unexpected.log");
    writeFileSync(ignoredNonOutput, "not generated release output\n");
    assert.throws(
      () => assertCleanReleaseSource(fixture, candidate),
      /release source\/worktree is dirty or untracked/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("compares tracked generated files with HEAD despite index visibility flags", () => {
  const fixture = writeMinimalReleaseFixture();
  const trackedPath = "packages/sytui/dist/tracked.js";
  const trackedFile = join(fixture, trackedPath);
  try {
    mkdirSync(join(trackedFile, ".."), { recursive: true });
    writeFileSync(trackedFile, "committed\n");
    runFixtureGit(fixture, ["add", "--force", trackedPath]);
    runFixtureGit(fixture, [
      "-c",
      "user.name=SyTUI release fixture",
      "-c",
      "user.email=release-fixture@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "tracked generated output",
    ]);
    const candidate = assertCleanReleaseSource(fixture);

    writeFileSync(trackedFile, "modified\n");
    assert.throws(
      () => assertCleanReleaseSource(fixture, candidate),
      /release source\/worktree is dirty or untracked/u,
    );

    for (const [flag, marker] of [
      ["--assume-unchanged", "h"],
      ["--skip-worktree", "S"],
    ]) {
      runFixtureGit(fixture, [
        "update-index",
        "--no-assume-unchanged",
        "--no-skip-worktree",
        trackedPath,
      ]);
      runFixtureGit(fixture, ["update-index", flag, trackedPath]);
      assert.equal(
        runFixtureGit(fixture, ["ls-files", "-v", "--", trackedPath]).slice(0, 1),
        marker,
      );
      assert.throws(
        () => assertCleanReleaseSource(fixture, candidate),
        /release source\/worktree is dirty or untracked/u,
      );
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("binds source identity to the unreplaced HEAD revision and tree", () => {
  const fixture = writeMinimalReleaseFixture();
  const replacementIndex = join(fixture, ".git", "replacement-index");
  const replacementMarker = join(fixture, "replacement-marker.txt");
  const defaultEnvironment = { ...process.env };
  delete defaultEnvironment.GIT_NO_REPLACE_OBJECTS;
  try {
    const originalRevision = runFixtureGit(
      fixture,
      ["--no-replace-objects", "rev-parse", "HEAD"],
      defaultEnvironment,
    ).trim();
    const originalTree = runFixtureGit(
      fixture,
      ["--no-replace-objects", "rev-parse", "HEAD^{tree}"],
      defaultEnvironment,
    ).trim();
    writeFileSync(replacementMarker, "replacement tree\n");
    const replacementEnvironment = { ...defaultEnvironment, GIT_INDEX_FILE: replacementIndex };
    runFixtureGit(fixture, ["read-tree", "HEAD"], replacementEnvironment);
    runFixtureGit(fixture, ["add", "--", "replacement-marker.txt"], replacementEnvironment);
    const replacementTree = runFixtureGit(fixture, ["write-tree"], replacementEnvironment).trim();
    const replacementRevision = runFixtureGit(
      fixture,
      [
        "-c",
        "user.name=SyTUI release fixture",
        "-c",
        "user.email=release-fixture@example.invalid",
        "commit-tree",
        replacementTree,
        "-p",
        originalRevision,
      ],
      {
        ...replacementEnvironment,
        GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
        GIT_AUTHOR_EMAIL: "release-fixture@example.invalid",
        GIT_AUTHOR_NAME: "SyTUI release fixture",
        GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
        GIT_COMMITTER_EMAIL: "release-fixture@example.invalid",
        GIT_COMMITTER_NAME: "SyTUI release fixture",
      },
    ).trim();
    runFixtureGit(fixture, ["replace", originalRevision, replacementRevision], defaultEnvironment);
    rmSync(replacementMarker);
    rmSync(replacementIndex, { force: true });

    const replacedTree = runFixtureGit(
      fixture,
      ["rev-parse", "HEAD^{tree}"],
      defaultEnvironment,
    ).trim();
    assert.notEqual(replacedTree, originalTree);
    assert.equal(replacedTree, replacementTree);

    assert.deepEqual(assertCleanReleaseSource(fixture), {
      revision: originalRevision,
      tree: originalTree,
    });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects repository-local Git credentials before child gates", () => {
  const fixture = writeMinimalReleaseFixture();
  const configPath = join(fixture, ".git/config");
  const cleanConfig = readFileSync(configPath, "utf8");
  try {
    for (const unsafeConfig of [
      "[credential]\n\thelper = store\n",
      "[http]\n\textraheader = Authorization: Bearer fixture-secret\n",
      '[http "https://github.invalid"]\n\textraheader = Authorization: Bearer fixture-secret\n',
    ]) {
      writeFileSync(configPath, `${cleanConfig}\n${unsafeConfig}`);
      let childCalls = 0;
      assert.throws(
        () =>
          runReleaseCheck({
            root: fixture,
            execute() {
              childCalls += 1;
            },
          }),
        /repository Git configuration contains credential helpers or authorization extraheaders/u,
      );
      assert.equal(childCalls, 0);
      writeFileSync(configPath, cleanConfig);
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects included and worktree Git credentials before child gates", () => {
  const fixture = writeMinimalReleaseFixture();
  const configPath = join(fixture, ".git/config");
  const includePath = join(fixture, ".git/release-unsafe.config");
  const worktreePath = join(fixture, ".git/config.worktree");
  const cleanConfig = readFileSync(configPath, "utf8");
  try {
    writeFileSync(
      includePath,
      '[http "https://github.invalid"]\n\textraheader = Authorization: Bearer included\n',
    );
    writeFileSync(configPath, `${cleanConfig}\n[include]\n\tpath = release-unsafe.config\n`);
    let childCalls = 0;
    assert.throws(
      () =>
        runReleaseCheck({
          root: fixture,
          execute() {
            childCalls += 1;
          },
        }),
      /repository Git configuration contains credential helpers or authorization extraheaders/u,
    );
    assert.equal(childCalls, 0);

    writeFileSync(configPath, `${cleanConfig}\n[extensions]\n\tworktreeConfig = true\n`);
    writeFileSync(worktreePath, '[credential "https://github.invalid"]\n\thelper = store\n');
    childCalls = 0;
    assert.throws(
      () =>
        runReleaseCheck({
          root: fixture,
          execute() {
            childCalls += 1;
          },
        }),
      /repository Git configuration contains credential helpers or authorization extraheaders/u,
    );
    assert.equal(childCalls, 0);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test(
  "does not let a PATH Git executable forge source identity",
  { skip: process.platform === "win32" },
  () => {
    const fixture = writeMinimalReleaseFixture();
    const fakeBin = mkdtempSync(join(tmpdir(), "sytui-fake-git-"));
    const marker = join(fakeBin, "invoked");
    try {
      const fakeGit = join(fakeBin, "git");
      writeFileSync(
        fakeGit,
        `#!/bin/sh\nprintf 'invoked\\n' > ${JSON.stringify(marker)}\nprintf 'git version 99.99.99\\n'\n`,
      );
      chmodSync(fakeGit, 0o755);
      const moduleUrl = pathToFileURL(join(ROOT, "scripts/release-check.mjs")).href;
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { assertCleanReleaseSource } from ${JSON.stringify(moduleUrl)}; assertCleanReleaseSource(${JSON.stringify(fixture)});`,
        ],
        {
          cwd: ROOT,
          env: { ...process.env, PATH: fakeBin },
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(existsSync(marker), false);
    } finally {
      rmSync(fixture, { force: true, recursive: true });
      rmSync(fakeBin, { force: true, recursive: true });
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
    assert.equal(calls.length, 9);
    assert.deepEqual(calls[0]?.args, [
      join(fixture, "packages/sytui/scripts/native-provenance.mjs"),
      "--verify-all",
    ]);
    assert.deepEqual(calls[1]?.args, ["run", "build:typescript"]);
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
    assert.equal(environment?.SYTUI_RELEASE_TEST_SECRET, undefined);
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
  } finally {
    rmSync(fixture, { force: true, recursive: true });
    rmSync(temporaryRoot, { force: true, recursive: true });
  }
});

void test("revalidates PLAN after child gates", { skip: process.platform === "win32" }, (t) => {
  for (const targetLabel of ["tests", "typecheck", "native provenance (final)"]) {
    const fixture = writeMinimalReleaseFixture();
    t.after(() => rmSync(fixture, { force: true, recursive: true }));
    const planPath = join(fixture, "PLAN.md");
    const previousPath = join(tmpdir(), `sytui-plan-previous-${process.pid}-${targetLabel}`);
    t.after(() => rmSync(previousPath, { force: true }));
    assert.throws(
      () =>
        runReleaseCheck({
          root: fixture,
          execute: (...args) =>
            args[3] === targetLabel &&
            (targetLabel === "tests"
              ? appendFileSync(planPath, "\n")
              : (renameSync(planPath, previousPath),
                targetLabel.includes("final")
                  ? symlinkSync(previousPath, planPath)
                  : writeFileSync(planPath, readFileSync(previousPath)))),
        }),
      /plan file/u,
    );
  }
});

void test("rejects an invalid plan before starting release child gates", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const planPath = join(fixture, "PLAN.md");
    const plan = readFileSync(planPath, "utf8")
      .replace(
        "### [TASK-001] Fixture task 1\n\n- **Status:** Complete",
        "### [TASK-001] Fixture task 1\n\n- **Status:** Pending",
      )
      .replace(
        "### [TASK-002] Fixture task 2\n\n- **Status:** Complete\n- **Depends on:** None",
        "### [TASK-002] Fixture task 2\n\n- **Status:** Complete\n- **Depends on:** TASK-001",
      );
    writeFileSync(planPath, plan);
    assert.throws(
      () => assertPlan(fixture, { mode: "progress" }),
      /plan task TASK-002 is Complete but dependency TASK-001 is Pending/u,
    );
    let childCalls = 0;
    assert.throws(
      () =>
        runReleaseCheck({
          root: fixture,
          execute() {
            childCalls += 1;
          },
        }),
      /plan release task TASK-001 must be Complete/u,
    );
    assert.equal(childCalls, 0);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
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
        assert.equal(execution.environment.RUSTUP_TOOLCHAIN, "1.85.0");
        assert.notEqual(execution.environment.CARGO_HOME, callerCargoHome);
        assert.equal(execution.environment.CARGO_NET_OFFLINE, "false");
        assert.equal(execution.environment.CARGO_HTTP_CAINFO, "/etc/ssl/cargo.pem");
        assert.equal(execution.environment.HTTPS_PROXY, "https://proxy.example.test:8443");
        assert.equal(execution.environment.SSL_CERT_FILE, "/etc/ssl/cert.pem");
        assert.equal(execution.environment.NO_PROXY, "127.0.0.1,localhost,cargo.example.test");
        assert.equal(execution.environment.PATH.split(delimiter)[0], pinnedBin);
        assert.equal(execution.environment.PATH.includes(cargoBin), false);
        assert.equal(existsSync(join(execution.environment.CARGO_HOME, "config.toml")), false);
        const result = spawnSync("cargo", ["--version"], {
          cwd: ROOT,
          env: execution.environment,
          encoding: "utf8",
        });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, "cargo 1.85.0 (fixture)\n");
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
      packageBuildOrder(fixture),
    );
    assert.equal(calls.find(({ name }) => name === "@sytui/host-node")?.script, "build:typescript");
    assert.equal(existsSync(staleOutput), false);
    assert.deepEqual(aggregateSnapshot(fixture), nativeBefore);

    const newPackageDirectory = join(fixture, "packages/new-widget");
    mkdirSync(newPackageDirectory, { recursive: true });
    writeFileSync(
      join(newPackageDirectory, "package.json"),
      `${JSON.stringify({
        name: "@sytui/new",
        version: "0.0.0",
        private: true,
        scripts: { build: "tsc", "build:typescript": "tsc" },
        dependencies: { "@sytui/core": "0.0.0" },
      })}\n`,
    );
    const newCalls = [];
    buildPackages({
      root: fixture,
      script: "build:typescript",
      execute(details) {
        newCalls.push(details);
      },
    });
    const newIndex = newCalls.findIndex(({ name }) => name === "@sytui/new");
    const coreIndex = newCalls.findIndex(({ name }) => name === "@sytui/core");
    assert.notEqual(newIndex, -1);
    assert.ok(coreIndex < newIndex);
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
      symlinkSync(externalDirectory, join(packageDirectory, "dist"), "dir");
      assert.throws(
        () => buildPackages({ root: fixture, script: "build:typescript", execute() {} }),
        /package output directory must be a real directory/u,
      );
      assert.equal(existsSync(externalMarker), true);
    } finally {
      rmSync(fixture, { force: true, recursive: true });
      rmSync(externalDirectory, { force: true, recursive: true });
    }
  },
);

void test("validates package identity and local dependency edges", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const manifestPath = join(fixture, "packages/sytui/package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.name = "@example/not-sytui";
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    assert.throws(() => packageBuildOrder(fixture), /invalid name/u);

    manifest.name = "sytui";
    manifest.dependencies["@sytui/missing"] = "0.0.0";
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    assert.throws(() => packageBuildOrder(fixture), /missing local package @sytui\/missing/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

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
          '[toolchain]\nchannel = "1.85.0"\nprofile = "minimal"\n',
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
          '[toolchain]\nchannel = "1.85.0"\nprofile = "minimal"\n',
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
  const mutations = [
    ["addition", (cells) => [...cells, { ...cells[0], id: "rogue-cell" }]],
    ["removal", (cells) => cells.slice(0, -1)],
    [
      "substitution",
      (cells) =>
        cells.map((cell, index) =>
          index === 0 ? { ...cell, target: "x86_64-pc-windows-msvc" } : cell,
        ),
    ],
  ];
  for (const [label, mutate] of mutations) {
    const fixture = writeMinimalReleaseFixture();
    try {
      const manifestPath = join(fixture, "packages/sytui-host-node/dist/native/manifest.json");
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
  const mutations = [
    ["addition", (cells) => [...cells, { ...cells[0], id: "rogue-cell" }]],
    ["removal", (cells) => cells.slice(0, -1)],
    [
      "substitution",
      (cells) =>
        cells.map((cell, index) =>
          index === 0 ? { ...cell, target: "x86_64-pc-windows-msvc" } : cell,
        ),
    ],
  ];
  for (const [label, mutate] of mutations) {
    const fixture = writeMinimalReleaseFixture();
    try {
      const configPath = join(fixture, "packages/sytui-host-node/native-artifacts.json");
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      config.cells = mutate(config.cells);
      writeFileSync(configPath, `${JSON.stringify(config)}\n`);
      assert.throws(() => assertReleaseContract(fixture), /native artifact cells is not/u, label);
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
          execute(_command, _args, _root, label) {
            if (label === "tests") {
              writeFileSync(
                join(fixture, "packages/sytui-host-node/dist/native/manifest.json"),
                "changed\n",
              );
            }
          },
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
    const manifestPath = join(fixture, "packages/sytui-host-node/dist/native/manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.aggregate = false;
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    assert.throws(
      () => runReleaseCheck({ root: fixture, execute() {} }),
      /candidate must be an aggregate/u,
    );

    writeAggregateCandidate(fixture);
    rmSync(join(fixture, "packages/sytui-host-node/dist/native/sytui-napi-win32-x64.node"));
    assert.throws(() => assertNativeAggregateCandidate(fixture), /win32-x64 artifact is missing/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
