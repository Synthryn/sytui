import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  assertNativeArtifactHasNoProducerPaths,
  assertNativeProducerRuntime,
  assertHermeticBuildEnvironment,
  buildEnvironment,
  cargoTargetLinkerEnvironment,
} from "../packages/sytui-host-node/scripts/build-native.mjs";
import {
  authenticateDarwinProducer,
  authenticateGnuProducerClosure,
  authenticateMuslLinkerClosure,
  gnuProducerToolEnvironment,
  maximumRequiredGlibcVersion,
} from "../packages/sytui-host-node/scripts/native-producer.mjs";
import {
  lockWindowsProducerFiles,
  snapshotWindowsMsvcProducer,
  windowsProducerExecutableEnvironment,
  windowsProducerLibraryEnvironment,
} from "./windows-producer.mjs";
import { writeTrustedRustupFixture } from "./release-check-fixture.mjs";
import {
  assertPinnedProducerCommands,
  pinnedReleaseToolchainIdentity,
  resolvePinnedReleaseToolchain,
  snapshotPinnedReleaseToolchain,
  verifyPinnedReleaseToolchain,
} from "./release-toolchain.mjs";
import { createIsolatedGitStore } from "./local-ci-git-store.mjs";
import { verifyLocalActCheckout } from "./local-act-checkout.mjs";
import { runTrustedGit } from "../packages/sytui/scripts/native-provenance-format.mjs";
await import("./local-ci-contract.test.mjs");

const ROOT = resolve(import.meta.dirname, "..");
const NATIVE_PROVENANCE_SCHEMA = JSON.parse(
  readFileSync(join(ROOT, "packages/sytui-host-node/native-provenance-schema.json"), "utf8"),
);
const identityPath = (path) => path;

function collectActionReferences(source) {
  return [...source.matchAll(/^[ \t]*(?:-[ \t]*)?uses[ \t]*:[ \t]+([^\s#]+)/gmu)].map(
    (match) => match[1],
  );
}

function assertPinnedActionReferences(references) {
  for (const reference of references) {
    if (reference.startsWith("./")) continue;
    assert.match(reference, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/u, reference);
  }
}

function darwinTarget() {
  return process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
}

function darwinArch(target) {
  return target.startsWith("aarch64") ? "arm64" : "x64";
}

function symlinkDirectoryType() {
  return process.platform === "win32" ? "junction" : "dir";
}

function writeSubstitutedProducerCommand(fakeBin, command, marker) {
  const windows = process.platform === "win32";
  const path = join(fakeBin, `${command}${windows ? ".cmd" : ""}`);
  writeFileSync(
    path,
    windows
      ? `@echo substituted> ${JSON.stringify(marker)}\r\n`
      : `#!/bin/sh\nprintf substituted > ${JSON.stringify(marker)}\n`,
  );
  if (!windows) chmodSync(path, 0o755);
}

function runGitFromStore(storeRoot, worktree, args) {
  const result = spawnSync("git", ["--git-dir", storeRoot, "--work-tree", worktree, ...args], {
    cwd: worktree,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function writeWindowsProducerFixture(root) {
  const configuration = NATIVE_PROVENANCE_SCHEMA.build.windowsMsvc;
  const target = configuration.targets["x86_64-pc-windows-msvc"];
  const toolset = join(root, "vs", "2022", "BuildTools", "VC", "Tools", "MSVC", "14.40.33807");
  const sdk = join(root, "sdk", "10.0.26100.0");
  const drivers = configuration.driverFiles.map((name) =>
    join(toolset, "bin", target.host, target.arch, name),
  );
  const libraries = [
    ...configuration.msvcLibraries.map((name) => join(toolset, "lib", target.arch, name)),
    ...configuration.sdkUmLibraries.map((name) => join(sdk, "um", target.arch, name)),
    ...configuration.sdkUcrtLibraries.map((name) => join(sdk, "ucrt", target.arch, name)),
  ];
  for (const path of drivers) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, peFixture(target.machine));
  }
  for (const path of libraries) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, coffArchiveFixture(target.machine));
  }
  return { configuration, sdk, toolset };
}

function peFixture(machine) {
  const bytes = Buffer.alloc(128);
  bytes.write("MZ");
  bytes.writeUInt32LE(64, 60);
  bytes.write("PE\0\0", 64, "binary");
  bytes.writeUInt16LE(machine, 68);
  return bytes;
}

function coffArchiveFixture(machine) {
  const object = Buffer.alloc(20);
  object.writeUInt16LE(machine);
  object.writeUInt16LE(1, 2);
  const header = `${"fixture/".padEnd(16)}${"0".padEnd(12)}${"0".padEnd(6)}${"0".padEnd(6)}${"100644".padEnd(8)}${String(object.byteLength).padEnd(10)}\`\n`;
  return Buffer.concat([Buffer.from("!<arch>\n"), Buffer.from(header), object]);
}

function trustedSignature(configuration) {
  return {
    subject: "CN=Microsoft Corporation, O=Microsoft Corporation, C=US",
    signerSha256: "a".repeat(64),
    rootSha256: configuration.codeSigning.rootSha256[0],
  };
}

function unlockedSnapshot() {
  return { assertHeld() {}, release() {} };
}

function writeDarwinProducerFixture(root, target) {
  const configuration = NATIVE_PROVENANCE_SCHEMA.build.darwinApple;
  const developerDir = join(root, "Developer");
  const sdkRoot = join(developerDir, "SDKs", "MacOSX.sdk");
  const bin = join(developerDir, "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(sdkRoot, { recursive: true });
  for (const path of [
    join(bin, "clang"),
    join(bin, "ld"),
    join(bin, "nm"),
    join(bin, "xcrun"),
    join(bin, "xcode-select"),
    join(bin, "xcodebuild"),
    join(bin, "codesign"),
  ]) {
    writeFileSync(path, path.split("/").at(-1));
  }
  writeFileSync(
    join(sdkRoot, "SDKSettings.json"),
    JSON.stringify({ Version: "15.5", ProductBuildVersion: "24F74" }),
  );
  const tools = {
    codesign: join(bin, "codesign"),
    xcodeSelect: join(bin, "xcode-select"),
    xcodebuild: join(bin, "xcodebuild"),
    xcrun: join(bin, "xcrun"),
  };
  const paths = Object.fromEntries(
    ["clang", "ld", "nm", "xcodebuild"].map((name) => [name, join(bin, name)]),
  );
  const run = (command, args) => {
    const output = { error: undefined, status: 0, stderr: "", stdout: "" };
    if (command === tools.xcodeSelect && args[0] === "-p") output.stdout = `${developerDir}\n`;
    else if (command === tools.xcodebuild && args[0] === "-version")
      output.stdout = "Xcode 16.4\nBuild version 16F6\n";
    else if (command === tools.xcrun && args.includes("--show-sdk-path"))
      output.stdout = `${sdkRoot}\n`;
    else if (command === tools.xcrun && args.includes("--show-sdk-build-version"))
      output.stdout = "24F74\n";
    else if (command === tools.xcrun && args.includes("--find"))
      output.stdout = `${paths[args.at(-1)] ?? join(bin, args.at(-1))}\n`;
    else if (command === tools.codesign && args[0] === "-dv")
      output.stderr =
        "Identifier=com.apple.fixture\nTeamIdentifier=not set\nCDHash=0123456789abcdef\nAuthority=Software Signing\n";
    return output;
  };
  return { configuration, developerDir, sdkRoot, target, tools, run };
}

void test("authenticates Apple clang, linker, Xcode, and SDK inputs before Cargo", () => {
  const target = darwinTarget();
  const fixture = mkdtempSync(join(tmpdir(), "sytui-darwin-producer-"));
  const producerFixture = writeDarwinProducerFixture(fixture, target);
  try {
    assert.throws(
      () => authenticateDarwinProducer({ target }, {}, { platform: "linux" }),
      /requires a macOS host/u,
    );
    const producer = authenticateDarwinProducer(
      { arch: darwinArch(target), target },
      {},
      {
        commands: producerFixture.tools,
        developerRoots: [realpathSync(producerFixture.developerDir)],
        platform: "darwin",
        run: producerFixture.run,
      },
    );
    assert.ok(producer);
    assert.equal(producer.identity.kind, "apple-clang");
    assert.equal(producer.identity.xcode.build, "16F6");
    assert.equal(producer.identity.sdk.build, "24F74");
    assert.deepEqual(
      producer.identity.files.map(({ path }) => path),
      producerFixture.configuration.requiredFiles,
    );
    assert.doesNotThrow(() => producer.assertUnchanged());
    writeFileSync(join(producerFixture.developerDir, "bin", "clang"), "tampered");
    assert.throws(() => producer.assertUnchanged(), /changed after authentication/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("requires an authenticated musl linker closure before Cargo", () => {
  assert.equal(authenticateMuslLinkerClosure({ target: "x86_64-unknown-linux-gnu" }, {}), null);
  assert.throws(
    () =>
      authenticateMuslLinkerClosure(
        { target: "x86_64-unknown-linux-musl" },
        { SYTUI_MUSL_TOOLCHAIN_ROOT: "/missing" },
      ),
    /SYTUI_NATIVE_LINKER_UNTRUSTED/u,
  );
  assert.throws(
    () =>
      authenticateMuslLinkerClosure(
        { target: "x86_64-unknown-linux-gnu" },
        { SYTUI_MUSL_TOOLCHAIN_ROOT: "/unexpected" },
      ),
    /must be unset for non-musl builds/u,
  );
});

void test(
  "scrubs inherited Cargo variables before the GNU producer",
  { skip: process.platform === "win32" },
  () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const lines = workflow.split(/\r?\n/u);
    const stepIndex = lines.findIndex(
      (line) => line.trim() === "- name: Reject ambient GNU producer tools",
    );
    assert.notEqual(stepIndex, -1, "GNU shadow producer workflow step must exist");

    const stepLines = [];
    for (let index = stepIndex; index < lines.length; index += 1) {
      if (index > stepIndex && /^ {6}- name: /u.test(lines[index])) break;
      stepLines.push(lines[index]);
    }
    const step = stepLines.join("\n");
    for (const declaration of [
      "CARGO_BUILD_TARGET: ${{ matrix.target }}",
      "CARGO_TARGET_DIR: ${{ runner.temp }}/sytui-gnu-shadow-target",
      "SOURCE_DATE_EPOCH: 0",
      "SYTUI_NATIVE_CELL: ${{ matrix.cell }}",
      'SYTUI_NATIVE_VERIFY_REPRODUCIBLE: "0"',
      "SYTUI_GNU_TOOLCHAIN_ROOT: ${{ runner.temp }}/sytui-gnu-toolchain",
    ]) {
      assert.ok(step.includes(declaration), `workflow env must preserve ${declaration}`);
    }

    const runIndex = stepLines.findIndex((line) => line.trim() === "run: |");
    assert.notEqual(runIndex, -1, "GNU shadow producer workflow step must have a shell body");
    const shellLines = [];
    for (const line of stepLines.slice(runIndex + 1)) {
      if (line.length > 0 && !line.startsWith("          ")) break;
      shellLines.push(line.length === 0 ? "" : line.slice(10));
    }
    const shell = shellLines.join("\n");
    assert.match(shell, /for TOOL in gcc ld ld\.bfd readelf objcopy;/u);

    const fixture = mkdtempSync(join(tmpdir(), "sytui-gnu-shadow-env-"));
    try {
      const fakeBin = join(fixture, "bin");
      const captureDir = join(fixture, "capture");
      mkdirSync(fakeBin);
      mkdirSync(captureDir);
      const npmStub = [
        "#!/bin/sh",
        "set -eu",
        `printf '%s\\n' "\${CARGO_INCREMENTAL-<unset>}" "\${CARGO_TERM_COLOR-<unset>}" "\${CARGO_UNRELATED_KEEP-<unset>}" "\${CARGO_BUILD_TARGET-<unset>}" "\${CARGO_TARGET_DIR-<unset>}" "\${SOURCE_DATE_EPOCH-<unset>}" "\${SYTUI_NATIVE_CELL-<unset>}" "\${SYTUI_NATIVE_VERIFY_REPRODUCIBLE-<unset>}" "\${SYTUI_GNU_TOOLCHAIN_ROOT-<unset>}" "$PATH" > "$CAPTURE_DIR/environment"`,
        `printf '%s\\n' "$@" > "$CAPTURE_DIR/arguments"`,
        'if [ -n "${MARKER_TOOL-}" ]; then : > "$RUNNER_TEMP/sytui-gnu-shadow/$MARKER_TOOL.invoked"; fi',
      ].join("\n");
      const npmPath = join(fakeBin, "npm");
      writeFileSync(npmPath, `${npmStub}\n`);
      chmodSync(npmPath, 0o755);

      const runProducer = (markerTool) =>
        spawnSync("/bin/bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", shell], {
          cwd: ROOT,
          encoding: "utf8",
          env: {
            PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
            RUNNER_TEMP: fixture,
            CAPTURE_DIR: captureDir,
            CARGO_INCREMENTAL: "1",
            CARGO_TERM_COLOR: "always",
            CARGO_UNRELATED_KEEP: "preserved",
            CARGO_BUILD_TARGET: "x86_64-unknown-linux-gnu",
            CARGO_TARGET_DIR: join(fixture, "sytui-gnu-shadow-target"),
            SOURCE_DATE_EPOCH: "0",
            SYTUI_NATIVE_CELL: "linux-x64-gnu",
            SYTUI_NATIVE_VERIFY_REPRODUCIBLE: "0",
            SYTUI_GNU_TOOLCHAIN_ROOT: join(fixture, "sytui-gnu-toolchain"),
            ...(markerTool === undefined ? {} : { MARKER_TOOL: markerTool }),
          },
        });

      const result = runProducer(undefined);
      assert.equal(result.status, 0, result.stderr);
      const observedEnvironment = readFileSync(join(captureDir, "environment"), "utf8")
        .trimEnd()
        .split(/\r?\n/u);
      assert.deepEqual(observedEnvironment.slice(0, 9), [
        "<unset>",
        "<unset>",
        "preserved",
        "x86_64-unknown-linux-gnu",
        join(fixture, "sytui-gnu-shadow-target"),
        "0",
        "linux-x64-gnu",
        "0",
        join(fixture, "sytui-gnu-toolchain"),
      ]);
      assert.equal(
        observedEnvironment[9],
        `${join(fixture, "sytui-gnu-shadow")}:${fakeBin}:${process.env.PATH ?? ""}`,
      );
      assert.deepEqual(
        readFileSync(join(captureDir, "arguments"), "utf8").trimEnd().split(/\r?\n/u),
        ["--prefix", "packages/sytui-host-node", "run", "build:native"],
      );

      const markerResult = runProducer("gcc");
      assert.notEqual(
        markerResult.status,
        0,
        "producer-tool marker must fail the shadow assertions",
      );
      assert.equal(existsSync(join(fixture, "sytui-gnu-shadow", "gcc.invoked")), true);
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  },
);

void test("requires an authenticated GNU producer and ignores shadow compiler tools", () => {
  assert.equal(authenticateGnuProducerClosure({ target: "aarch64-apple-darwin" }, {}), null);
  assert.throws(
    () =>
      authenticateGnuProducerClosure(
        { target: "x86_64-unknown-linux-gnu" },
        { SYTUI_GNU_TOOLCHAIN_ROOT: "/missing" },
      ),
    /SYTUI_NATIVE_LINKER_UNTRUSTED/u,
  );
  assert.throws(
    () =>
      authenticateGnuProducerClosure(
        { target: "x86_64-unknown-linux-musl" },
        { SYTUI_GNU_TOOLCHAIN_ROOT: "/unexpected" },
      ),
    /must be unset for non-GNU builds/u,
  );

  const configuration =
    NATIVE_PROVENANCE_SCHEMA.build.cargo.gnuTargetConfigurations["x86_64-unknown-linux-gnu"];
  const root = "/authenticated/gnu";
  const gnuProducer = {
    root,
    configuration,
    linker: `${root}/usr/bin/gcc`,
    readelf: `${root}/usr/bin/readelf`,
  };
  const environment = buildEnvironment(
    "/tmp/target",
    {
      os: "linux",
      platformAbi: "gnu",
      target: "x86_64-unknown-linux-gnu",
    },
    {
      binDirectory: "/authenticated/rust/bin",
      rustc: "/authenticated/rust/bin/rustc",
      target: "x86_64-unknown-linux-gnu",
      toolchainDirectory: "/authenticated/rust",
    },
    null,
    { HOME: "/tmp/home", PATH: "/attacker" },
    ROOT,
    null,
    gnuProducer,
  );
  assert.equal(environment.PATH.includes("/attacker"), false);
  assert.equal(environment.PATH, "/authenticated/rust/bin:/authenticated/gnu/usr/bin");
  assert.equal(
    environment.CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER,
    join(ROOT, configuration.producer.linkerWrapper),
  );
  assert.deepEqual(gnuProducerToolEnvironment(gnuProducer), {
    PATH: "/authenticated/gnu/usr/bin",
  });
});

void test("extracts and orders the maximum required GLIBC symbol version", () => {
  assert.equal(
    maximumRequiredGlibcVersion(
      "Name: GLIBC_2.2.5 Name: GLIBC_2.28 Name: GLIBC_2.17 Name: GLIBC_2.9",
    ),
    "2.28",
  );
  assert.equal(maximumRequiredGlibcVersion("GCC_4.2.0"), undefined);
  for (const requirement of ["GLIBC_PRIVATE", "GLIBC_ABI_DT_RELR", "GLIBC_2.latest"]) {
    assert.throws(
      () => maximumRequiredGlibcVersion(`Name: ${requirement}`),
      new RegExp(
        `SYTUI_NATIVE_GLIBC_REQUIREMENT_INVALID: unsupported GLIBC requirement ${requirement}`,
        "u",
      ),
    );
  }
});

void test("rejects Node preload injection at the native producer boundary", () => {
  assert.doesNotThrow(() => assertNativeProducerRuntime({}, []));
  for (const environment of [
    { NODE_OPTIONS: "--require=/tmp/preload.cjs" },
    { node_options: "--import=/tmp/preload.mjs" },
    { NODE_PATH: "/tmp/substituted-modules" },
  ]) {
    assert.throws(
      () => assertNativeProducerRuntime(environment, []),
      /must be unset at the native producer boundary/u,
    );
  }
  assert.throws(
    () => assertNativeProducerRuntime({}, ["--import=/tmp/preload.mjs"]),
    /Node runtime options must be absent/u,
  );
});

void test("remaps every native producer source root and rejects leaked paths", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-native-remap-"));
  try {
    const repositoryRoot = join(fixture, "repository root");
    const home = join(fixture, "home");
    const cargoHome = join(home, ".cargo");
    const targetRoot = join(fixture, "target root");
    const toolchainRoot = join(fixture, "toolchain root");
    const artifact = join(fixture, "artifact.node");
    const developerRoot = join(fixture, "Developer");
    const sdkRoot = join(developerRoot, "SDKs", "MacOSX.sdk");
    for (const path of [repositoryRoot, cargoHome, targetRoot, toolchainRoot, sdkRoot]) {
      mkdirSync(path, { recursive: true });
    }
    const darwinProducer = {
      developerDir: developerRoot,
      sdkRoot,
      clang: join(developerRoot, "usr", "bin", "clang"),
      linker: join(developerRoot, "usr", "bin", "ld"),
      nm: join(developerRoot, "usr", "bin", "nm"),
    };
    const toolchain = {
      binDirectory: join(toolchainRoot, "bin"),
      rustc: join(toolchainRoot, "bin", "rustc"),
      target: "aarch64-apple-darwin",
      toolchainDirectory: toolchainRoot,
    };
    const environment = buildEnvironment(
      targetRoot,
      { os: "darwin", platformAbi: "darwin", target: toolchain.target },
      toolchain,
      null,
      { PATH: process.env.PATH, HOME: home, CARGO_HOME: cargoHome },
      repositoryRoot,
      undefined,
      undefined,
      undefined,
      darwinProducer,
    );
    assert.equal(Object.hasOwn(environment, "RUSTFLAGS"), false);
    const flags = environment.CARGO_ENCODED_RUSTFLAGS.split("\u001f");
    const remaps = [
      [repositoryRoot, "/sytui"],
      [join(cargoHome, "registry", "src"), "/cargo/registry/src"],
      [join(cargoHome, "git", "checkouts"), "/cargo/git/checkouts"],
      [targetRoot, "/cargo-target"],
      [toolchainRoot, "/rust-toolchain"],
    ];
    for (const [path, logical] of remaps) {
      assert.equal(flags.includes(`--remap-path-prefix=${path}=${logical}`), true);
    }
    const injectedHome = join(fixture, "home\u001f-Copt-level=0\u001f");
    const injectedCargoHome = join(injectedHome, ".cargo");
    mkdirSync(injectedCargoHome, { recursive: true });
    assert.throws(
      () =>
        buildEnvironment(
          targetRoot,
          { os: "darwin", platformAbi: "darwin", target: toolchain.target },
          toolchain,
          null,
          { PATH: process.env.PATH, HOME: injectedHome, CARGO_HOME: injectedCargoHome },
          repositoryRoot,
        ),
      /Rust flags must not contain control characters/u,
    );
    writeFileSync(artifact, `compiled from ${cargoHome}/registry/src/crate/src/lib.rs`);
    assert.throws(
      () =>
        assertNativeArtifactHasNoProducerPaths(
          artifact,
          remaps.map(([path, logical]) => ({ path, logical })),
        ),
      /SYTUI_NATIVE_PATH_LEAK/u,
    );
    writeFileSync(artifact, "compiled from /cargo/registry/src/crate/src/lib.rs");
    assert.doesNotThrow(() =>
      assertNativeArtifactHasNoProducerPaths(
        artifact,
        remaps.map(([path, logical]) => ({ path, logical })),
      ),
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("snapshots Windows linker, SDK, and CRT inputs and rejects later replacements", () => {
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), "sytui-windows-producer-")));
  let snapshot;
  try {
    const { configuration, sdk, toolset } = writeWindowsProducerFixture(fixture);
    const options = {
      cell: { target: "x86_64-pc-windows-msvc" },
      configuration,
      platform: "win32",
      temporaryRoot: fixture,
      msvcRoots: [join(fixture, "vs")],
      sdkRoots: [join(fixture, "sdk")],
      lockSnapshot: unlockedSnapshot,
    };
    assert.throws(
      () =>
        snapshotWindowsMsvcProducer({
          ...options,
          authenticateFile: () => ({
            ...trustedSignature(configuration),
            rootSha256: "b".repeat(64),
          }),
        }),
      /untrusted root/u,
    );
    snapshot = snapshotWindowsMsvcProducer({
      ...options,
      authenticateFile: () => trustedSignature(configuration),
    });
    assert.ok(snapshot);
    assert.deepEqual(
      cargoTargetLinkerEnvironment({ target: "x86_64-pc-windows-msvc" }, null, snapshot),
      {
        CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER: snapshot.linker,
      },
    );
    assert.deepEqual(windowsProducerLibraryEnvironment(snapshot), {
      LIB: snapshot.libraryDirectories.join(";"),
    });
    assert.deepEqual(windowsProducerExecutableEnvironment({ binDirectory: "C:\\rust" }, snapshot), {
      COMSPEC: "C:\\Windows\\System32\\cmd.exe",
      PATH: ["C:\\rust", snapshot.binDirectory, ...snapshot.systemDirectories].join(";"),
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
      SystemRoot: "C:\\Windows",
      VSLANG: "1033",
      WINDIR: "C:\\Windows",
    });
    assert.equal(snapshot.identity.kind, "windows-msvc");
    assert.equal(snapshot.identity.targetArch, "x64");
    assert.equal(snapshot.identity.toolsetVersion, "14.40.33807");
    assert.equal(snapshot.identity.sdkVersion, "10.0.26100.0");
    snapshot.assertUnchanged();

    const sourceLinker = join(toolset, "bin", "Hostx64", "x64", "link.exe");
    appendFileSync(sourceLinker, "substituted");
    assert.throws(() => snapshot.assertUnchanged(), /producer input changed after authentication/u);
    writeFileSync(sourceLinker, peFixture(configuration.targets["x86_64-pc-windows-msvc"].machine));

    const sdkLibrary = join(sdk, "um", "x64", "kernel32.lib");
    appendFileSync(sdkLibrary, "substituted");
    assert.throws(() => snapshot.assertUnchanged(), /producer input changed after authentication/u);
    writeFileSync(
      sdkLibrary,
      coffArchiveFixture(configuration.targets["x86_64-pc-windows-msvc"].machine),
    );

    const crtLibrary = join(toolset, "lib", "x64", "vcruntime.lib");
    appendFileSync(crtLibrary, "substituted");
    assert.throws(() => snapshot.assertUnchanged(), /producer input changed after authentication/u);
  } finally {
    snapshot?.cleanup();
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("Windows linker discovery rejects missing material inputs and reparse points", () => {
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), "sytui-windows-producer-invalid-")));
  try {
    const { configuration, sdk, toolset } = writeWindowsProducerFixture(fixture);
    const options = {
      cell: { target: "x86_64-pc-windows-msvc" },
      configuration,
      platform: "win32",
      temporaryRoot: fixture,
      msvcRoots: [join(fixture, "vs")],
      sdkRoots: [join(fixture, "sdk")],
      authenticateFile: () => trustedSignature(configuration),
      lockSnapshot: unlockedSnapshot,
    };
    for (const path of [
      join(toolset, "bin", "Hostx64", "x64", "link.exe"),
      join(toolset, "lib", "x64", "vcruntime.lib"),
      join(sdk, "um", "x64", "kernel32.lib"),
      join(sdk, "ucrt", "x64", "ucrt.lib"),
    ]) {
      const contents = readFileSync(path);
      rmSync(path);
      assert.throws(() => snapshotWindowsMsvcProducer(options), /no complete/u);
      writeFileSync(path, contents);
    }

    const machine = configuration.targets["x86_64-pc-windows-msvc"].machine;
    const linker = join(toolset, "bin", "Hostx64", "x64", "link.exe");
    writeFileSync(linker, peFixture(0xaa64));
    assert.throws(
      () => snapshotWindowsMsvcProducer(options),
      /executable architecture is invalid/u,
    );
    writeFileSync(linker, peFixture(machine));
    const library = join(sdk, "um", "x64", "kernel32.lib");
    writeFileSync(library, coffArchiveFixture(0xaa64));
    assert.throws(() => snapshotWindowsMsvcProducer(options), /library architecture is invalid/u);
    writeFileSync(library, coffArchiveFixture(machine));

    const backing = `${toolset}-backing`;
    renameSync(toolset, backing);
    symlinkSync(backing, toolset, symlinkDirectoryType());
    assert.throws(() => snapshotWindowsMsvcProducer(options), /no complete MSVC toolset/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test(
  "Windows producer guard denies synchronized writes and replacement",
  { skip: process.platform !== "win32" },
  () => {
    const fixture = realpathSync(mkdtempSync(join(tmpdir(), "sytui-windows-guard-test-")));
    const path = join(fixture, "producer.bin");
    let guard;
    try {
      writeFileSync(path, "authenticated");
      guard = lockWindowsProducerFiles([path], { temporaryRoot: fixture });
      const program = String.raw`
const { renameSync, writeFileSync } = require("node:fs");
try { writeFileSync(process.argv[1], "substituted"); process.exit(2); } catch {}
try { renameSync(process.argv[1], process.argv[1] + ".moved"); process.exit(3); } catch {}
`;
      const replacement = spawnSync(process.execPath, ["-e", program, path]);
      assert.equal(replacement.status, 0);
      assert.equal(readFileSync(path, "utf8"), "authenticated");
      guard.assertHeld();
    } finally {
      guard?.release();
      rmSync(fixture, { force: true, recursive: true });
    }
  },
);

void test(
  "Windows producer guard treats malicious TEMP paths as inert data",
  { skip: process.platform !== "win32" },
  () => {
    const fixture = realpathSync(mkdtempSync(join(tmpdir(), "sytui-windows-temp-test-")));
    const marker = join(process.cwd(), "sytui-315-temp-injected");
    const hostileTemp = join(fixture, "temp-$(New-Item sytui-315-temp-injected)");
    const path = join(hostileTemp, "producer.bin");
    let guard;
    try {
      rmSync(marker, { force: true });
      mkdirSync(hostileTemp);
      writeFileSync(path, "authenticated");
      guard = lockWindowsProducerFiles([path], { temporaryRoot: hostileTemp });
      guard.assertHeld();
      assert.equal(existsSync(marker), false);
    } finally {
      guard?.release();
      rmSync(marker, { force: true });
      rmSync(fixture, { force: true, recursive: true });
    }
  },
);

void test("Windows producer rejects inherited SDK, CRT, and toolchain redirects", () => {
  for (const name of "INCLUDE LIB LIBPATH VCINSTALLDIR VCToolsInstallDir VSINSTALLDIR WindowsSdkDir WindowsSDKVersion".split(
    " ",
  )) {
    assert.throws(
      () => assertHermeticBuildEnvironment({ HOME: tmpdir(), PATH: "", [name]: "C:\\attacker" }),
      new RegExp(`${name} must be unset`, "u"),
    );
  }
});

void test("rejects substituted native producer commands and changed pinned toolchain components", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-native-producer-"));
  const fakeBin = join(fixture, "fake-bin");
  const marker = join(fixture, "substituted-producer-ran");
  try {
    cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
    cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
    const installed = writeTrustedRustupFixture(fixture);
    const toolchain = resolvePinnedReleaseToolchain(fixture, installed.target);
    assert.deepEqual(toolchain.identity, pinnedReleaseToolchainIdentity(fixture, installed.target));
    mkdirSync(fakeBin);
    for (const command of ["cargo", "rustc"]) {
      writeSubstitutedProducerCommand(fakeBin, command, marker);
    }
    assert.throws(
      () => assertPinnedProducerCommands(toolchain, { PATH: fakeBin, PATHEXT: ".CMD" }),
      /native producer cargo command is not pinned/u,
    );
    assert.equal(existsSync(marker), false);

    const installedComponents = join(installed.toolchainDirectory, "lib", "rustlib", "components");
    const componentSet = readFileSync(installedComponents, "utf8");
    writeFileSync(
      installedComponents,
      componentSet.split(/\r?\n/u).filter(Boolean).toSorted().join("\n") + "\n",
    );
    assert.deepEqual(
      resolvePinnedReleaseToolchain(fixture, installed.target).identity,
      pinnedReleaseToolchainIdentity(fixture, installed.target),
    );
    appendFileSync(installedComponents, `rustc-dev-${installed.target}\n`);
    assert.throws(
      () => resolvePinnedReleaseToolchain(fixture, installed.target),
      /component set is not trusted/u,
    );
    writeFileSync(installedComponents, componentSet);
    appendFileSync(installed.components.sysroot, "changed\n");
    assert.throws(
      () => resolvePinnedReleaseToolchain(fixture, installed.target),
      /toolchain tree digest is not trusted/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("authenticates a cross-target rust-std archive separately from its executable host", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-native-cross-target-"));
  try {
    cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
    cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
    const installed = writeTrustedRustupFixture(fixture);
    const target = "fixture-cross-target";
    const rustlib = join(installed.toolchainDirectory, "lib", "rustlib");
    const targetLibrary = join(rustlib, target, "lib", "libstd-fixture.rlib");
    mkdirSync(join(targetLibrary, ".."), { recursive: true });
    writeFileSync(targetLibrary, "cross rust std fixture\n");
    writeFileSync(
      join(rustlib, `manifest-rust-std-${target}`),
      `file:lib/rustlib/${target}/lib/libstd-fixture.rlib\n`,
    );
    appendFileSync(join(rustlib, "components"), `rust-std-${target}\n`);

    const relativePath = `lib/rustlib/${target}/lib/libstd-fixture.rlib`;
    const componentHash = createHash("sha256");
    componentHash.update(`component\0rust-std-${target}\0`);
    componentHash.update(`file\0${relativePath}\0`);
    componentHash.update(createHash("sha256").update(readFileSync(targetLibrary)).digest("hex"));
    componentHash.update("\0");
    const provenancePath = join(fixture, "release-toolchain.json");
    const provenance = JSON.parse(readFileSync(provenancePath, "utf8"));
    provenance.targets[target] = {
      host: installed.target,
      targetRustStdTreeSha256: componentHash.digest("hex"),
    };
    writeFileSync(provenancePath, `${JSON.stringify(provenance)}\n`);

    const toolchain = resolvePinnedReleaseToolchain(fixture, target);
    assert.equal(toolchain.host, installed.target);
    assert.equal(toolchain.target, target);
    assert.equal(toolchain.name, `1.85.0-${installed.target}`);
    appendFileSync(targetLibrary, "changed\n");
    assert.throws(
      () => resolvePinnedReleaseToolchain(fixture, target),
      /target archive digest is not trusted/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test(
  "uses an immutable producer snapshot across a controlled installed-toolchain replacement",
  {
    skip: process.platform === "win32",
  },
  () => {
    const fixture = mkdtempSync(join(tmpdir(), "sytui-native-producer-race-"));
    let snapshot;
    try {
      cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
      cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
      const installed = writeTrustedRustupFixture(fixture);
      const undeclaredExecutable = join(installed.binDirectory, "rustc-wrapper");
      writeFileSync(undeclaredExecutable, "#!/bin/sh\nexit 99\n");
      chmodSync(undeclaredExecutable, 0o755);
      snapshot = snapshotPinnedReleaseToolchain(
        resolvePinnedReleaseToolchain(fixture, installed.target),
      );
      const marker = join(fixture, "replacement-ran");
      writeFileSync(
        installed.cargo,
        `#!${process.execPath}\nimport { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "ran");\n`,
      );
      chmodSync(installed.cargo, 0o755);
      appendFileSync(installed.rustc, "changed\n");
      appendFileSync(installed.components.sysroot, "changed\n");

      assert.deepEqual(
        verifyPinnedReleaseToolchain(snapshot, { PATH: snapshot.binDirectory }),
        pinnedReleaseToolchainIdentity(fixture, installed.target),
      );
      assert.equal(existsSync(marker), false);
      assert.equal(existsSync(join(snapshot.binDirectory, "rustc-wrapper")), false);
      assert.equal(lstatSync(snapshot.cargo).mode & 0o222, 0);
      assert.equal(lstatSync(snapshot.toolchainDirectory).mode & 0o222, 0);
    } finally {
      snapshot?.cleanup();
      rmSync(fixture, { force: true, recursive: true });
    }
  },
);

void test("authenticates a clean runner toolchain independently of process locale", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-native-producer-locale-"));
  try {
    cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
    cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
    const installed = writeTrustedRustupFixture(fixture);
    const moduleUrl = pathToFileURL(join(ROOT, "scripts/release-toolchain.mjs")).href;
    const program = `import { resolvePinnedReleaseToolchain } from ${JSON.stringify(moduleUrl)}; resolvePinnedReleaseToolchain(${JSON.stringify(fixture)}, ${JSON.stringify(installed.target)});`;
    for (const locale of ["C", "tr_TR.UTF-8"]) {
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
        env: { ...process.env, LANG: locale, LC_ALL: locale },
        encoding: "utf8",
      });
      assert.equal(result.status, 0, `${locale}: ${result.stderr}`);
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("installs authenticated Rust and GNU producer trees in every native-building CI job", () => {
  const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  for (const [job, toolchain] of [
    ["check", "1.85.0"],
    ["cross-language-conformance", "1.85.0-x86_64-unknown-linux-gnu"],
    ["native-artifacts", "1.85.0-${{ matrix.target }}"],
    ["native-artifact-aggregate", "1.85.0-x86_64-unknown-linux-gnu"],
  ]) {
    const block = new RegExp(`\\n  ${job}:\\n([\\s\\S]*?)(?=\\n  [a-z][a-z-]+:\\n|$)`, "u").exec(
      workflow,
    )?.[1];
    assert.ok(block, job);
    if (job === "check") {
      assert.match(block, /^[ \t]*toolchain: 1\.85\.0[ \t]*$/mu, job);
      assert.doesNotMatch(
        block,
        /^[ \t]*toolchain: 1\.85\.0-x86_64-unknown-linux-gnu[ \t]*$/mu,
        job,
      );
    } else {
      assert.equal(block.includes(`toolchain: ${toolchain}`), true, job);
    }
    assert.match(block, /components: rustfmt, clippy/u, job);
  }
  assert.match(
    workflow,
    /rustup target add "\$\{\{ matrix\.target \}\}" --toolchain "1\.85\.0-\$\{\{ matrix\.host \}\}"/u,
  );
  const nativeArtifactJob = /\n  native-artifacts:\n([\s\S]*?)(?=\n  [a-z][a-z-]+:\n|$)/u.exec(
    workflow,
  )?.[1];
  assert.ok(nativeArtifactJob);
  const jobEnvironment = nativeArtifactJob.slice(0, nativeArtifactJob.indexOf("    strategy:"));
  assert.match(jobEnvironment, /    env:\n      NODE_OPTIONS: ""\n      NODE_PATH: ""\n/u);
  assert.doesNotMatch(jobEnvironment, /CARGO_NET_OFFLINE/u);
  assert.equal(nativeArtifactJob.match(/NODE_(?:OPTIONS|PATH):/gu)?.length, 2);
  for (const identity of Object.values(
    NATIVE_PROVENANCE_SCHEMA.build.cargo.gnuTargetConfigurations,
  )) {
    assert.equal(nativeArtifactJob.includes(`producer_image: ${identity.producer.image}`), true);
  }
  assert.match(
    nativeArtifactJob,
    /docker export "\$CONTAINER_ID" \| tar -C "\$SYTUI_GNU_TOOLCHAIN_ROOT"/u,
  );
  assert.match(nativeArtifactJob, /SYTUI_GNU_TOOLCHAIN_ROOT: \$\{\{ matrix\.libc == 'gnu'/u);
  assert.match(nativeArtifactJob, /for TOOL in gcc ld ld\.bfd readelf objcopy/u);
  assert.match(nativeArtifactJob, /PATH="\$SHADOW_DIR:\$PATH" npm/u);
  assert.match(nativeArtifactJob, /test ! -e "\$SHADOW_DIR\/\$TOOL\.invoked"/u);
  assert.match(
    nativeArtifactJob,
    /node packages\/sytui-host-node\/test\/glibc-load-rejection\.mjs/u,
  );
  assert.doesNotMatch(workflow, /--force-non-host/u);
});

void test("pins the local ARM64 GNU producer closure without a check-job pull", () => {
  const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const dockerfile = readFileSync(join(ROOT, "scripts/local-ci-runner.Dockerfile"), "utf8");
  const actrc = readFileSync(join(ROOT, ".actrc"), "utf8");
  const configuration =
    NATIVE_PROVENANCE_SCHEMA.build.cargo.gnuTargetConfigurations["aarch64-unknown-linux-gnu"];
  const producer = configuration.producer;

  assert.match(
    dockerfile,
    new RegExp(
      `FROM --platform=linux/arm64 ${producer.image.replaceAll(".", "\\.")} AS sytui-gnu-producer`,
      "u",
    ),
  );
  assert.match(
    dockerfile,
    /ENV SYTUI_GNU_TOOLCHAIN_ROOT=\/opt\/sytui-gnu-toolchain \\\s+SYTUI_GNU_MACHINE=aarch64-redhat-linux/u,
  );
  for (const path of producer.archivePaths)
    assert.equal(dockerfile.includes(`/${path}`), true, path);
  const checkJob = workflow.match(/\n  check:\n([\s\S]*?)(?=\n  docs:\n)/u)?.[1];
  assert.ok(checkJob);
  assert.match(checkJob, /Verify local GNU producer closure/u);
  assert.doesNotMatch(checkJob, /docker\s+(?:pull|create|export)/u);
  assert.match(actrc, /--container-options --user 1000:1000/u);
  assert.match(actrc, /--container-daemon-socket -/u);
  assert.match(actrc, /--action-offline-mode/u);
});

void test("preserves local Act Git source identity without credentials", () => {
  const packageJson = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const actrc = readFileSync(join(ROOT, ".actrc"), "utf8");
  const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  assert.match(packageJson.scripts?.["ci:local"], /node scripts\/local-ci-git-store\.mjs/u);
  assert.match(packageJson.scripts?.["ci:local"], /docker volume create/u);
  assert.match(packageJson.scripts?.["ci:local"], /docker cp "\$git_store\/\."/u);
  assert.match(packageJson.scripts?.["ci:local"], /docker volume rm "\$git_volume"/u);
  assert.match(packageJson.scripts?.["ci:local"], /--env "SYTUI_GIT_DIR=\/sytui-act-git"/u);
  assert.match(packageJson.scripts?.["ci:local"], /--volume \$\{git_volume\}:\/sytui-act-git:ro/u);
  assert.match(packageJson.scripts?.["ci:local"], /act push[\s\S]*--rm/u);
  assert.doesNotMatch(packageJson.scripts?.["ci:local"], /git-common-dir|--bind|--secret/u);
  assert.doesNotMatch(actrc, /--bind|--volume/u);
  assert.match(
    workflow,
    /uses: actions\/checkout@[0-9a-f]{40}(?: # v4\.2\.2)?\n        with:\n          persist-credentials: false/u,
  );
  assert.match(workflow, /Restore local isolated Git source identity/u);
  assert.match(workflow, /if \[\[ -e \.git \]\]; then[\s\S]*?rm \.git/u);
  assert.match(workflow, /if: \$\{\{ env\.ACT == 'true' \}\}/u);
  assert.match(
    workflow,
    /import \{ verifyLocalActCheckout \} from "\.\/scripts\/local-act-checkout\.mjs"/u,
  );
  assert.match(workflow, /verifyLocalActCheckout/u);
  assert.match(
    workflow,
    /export GIT_CONFIG_KEY_0=safe\.directory[\s\S]*?export GIT_CONFIG_VALUE_0="\$checkout_root"/u,
  );
  assert.match(workflow, /printf 'GIT_CONFIG_VALUE_0=%s\\n' "\$checkout_root"/u);
  assert.match(workflow, /export GIT_CONFIG_GLOBAL=\/dev\/null/u);
  assert.match(workflow, /export GIT_CONFIG_NOSYSTEM=1/u);
  assert.doesNotMatch(workflow, /safe\.directory[^\n]*\*/u);
  assert.match(workflow, /test "\$\(git rev-parse HEAD\)" = "\$GITHUB_SHA"/u);
  assert.match(workflow, /git rev-parse 'HEAD\^\{tree\}'/u);
  assert.doesNotMatch(packageJson.scripts?.["ci:local"], /no-skip-checkout|github-token|--secret/u);
});

void test("verifies the local Act checkout before exporting Git trust", () => {
  const physicalCheckout = "/workspace/sytui";
  const cases = [
    {
      name: "literal physical checkout",
      currentDirectory: physicalCheckout,
      workspace: physicalCheckout,
      gitDirectory: "/sytui-act-git",
      realpath: identityPath,
      expected: { gitDirectory: "/sytui-act-git", workspace: physicalCheckout },
    },
    {
      name: "workspace symlink",
      currentDirectory: physicalCheckout,
      workspace: "/workspace/link",
      gitDirectory: "/sytui-act-git",
      realpath: (path) => (path === "/workspace/link" ? physicalCheckout : path),
      error: /must equal its physical realpath/u,
    },
    {
      name: "current checkout symlink",
      currentDirectory: "/workspace/link",
      workspace: physicalCheckout,
      gitDirectory: "/sytui-act-git",
      realpath: (path) => (path === "/workspace/link" ? physicalCheckout : path),
      error: /must equal its physical realpath/u,
    },
    {
      name: "workspace parent alias",
      currentDirectory: physicalCheckout,
      workspace: "/workspace/sytui/../sytui",
      gitDirectory: "/sytui-act-git",
      realpath: identityPath,
      error: /contains a path alias/u,
    },
    {
      name: "workspace duplicate separator",
      currentDirectory: physicalCheckout,
      workspace: "/workspace//sytui",
      gitDirectory: "/sytui-act-git",
      realpath: identityPath,
      error: /contains a path alias/u,
    },
    {
      name: "workspace trailing separator",
      currentDirectory: physicalCheckout,
      workspace: "/workspace/sytui/",
      gitDirectory: "/sytui-act-git",
      realpath: identityPath,
      error: /contains a path alias/u,
    },
    {
      name: "workspace wildcard",
      currentDirectory: physicalCheckout,
      workspace: "/workspace/*",
      gitDirectory: "/sytui-act-git",
      realpath: identityPath,
      error: /not a literal physical path/u,
    },
    {
      name: "workspace question wildcard",
      currentDirectory: physicalCheckout,
      workspace: "/workspace/with?glob",
      gitDirectory: "/sytui-act-git",
      realpath: identityPath,
      error: /not a literal physical path/u,
    },
    {
      name: "workspace control character",
      currentDirectory: physicalCheckout,
      workspace: "/workspace/with\nnewline",
      gitDirectory: "/sytui-act-git",
      realpath: identityPath,
      error: /not a literal physical path/u,
    },
    {
      name: "workspace NUL character",
      currentDirectory: physicalCheckout,
      workspace: "/workspace/with\0nul",
      gitDirectory: "/sytui-act-git",
      realpath: identityPath,
      error: /not a literal physical path/u,
    },
    {
      name: "workspace Git interpolation",
      currentDirectory: physicalCheckout,
      workspace: "/workspace/%(prefix)/repo",
      gitDirectory: "/sytui-act-git",
      realpath: identityPath,
      error: /not a literal physical path/u,
    },
    {
      name: "wrong Git store",
      currentDirectory: physicalCheckout,
      workspace: physicalCheckout,
      gitDirectory: "/attacker-git",
      realpath: identityPath,
      error: /ACT requires SYTUI_GIT_DIR=\/sytui-act-git/u,
    },
  ];
  for (const testCase of cases) {
    const options = {
      act: "true",
      gitDirectory: testCase.gitDirectory,
      workspace: testCase.workspace,
      currentDirectory: testCase.currentDirectory,
      realpath: testCase.realpath,
    };
    if (testCase.expected !== undefined) {
      assert.deepEqual(verifyLocalActCheckout(options), testCase.expected, testCase.name);
      const calls = [];
      runTrustedGit(["status"], testCase.currentDirectory, {
        platform: "linux",
        environment: {
          ACT: "true",
          SYTUI_GIT_DIR: testCase.gitDirectory,
          GITHUB_WORKSPACE: testCase.workspace,
        },
        realpath: testCase.realpath,
        execute(path, args, executeOptions) {
          calls.push({ args, executeOptions, path });
          return "ok";
        },
      });
      assert.deepEqual(
        calls[0].args,
        ["-c", `safe.directory=${physicalCheckout}`, "--no-replace-objects", "status"],
        testCase.name,
      );
    } else {
      assert.throws(() => verifyLocalActCheckout(options), testCase.error, testCase.name);
      assert.throws(
        () =>
          runTrustedGit(["status"], testCase.currentDirectory, {
            platform: "linux",
            environment: {
              ACT: "true",
              SYTUI_GIT_DIR: testCase.gitDirectory,
              GITHUB_WORKSPACE: testCase.workspace,
            },
            realpath: testCase.realpath,
            execute() {
              throw new Error("trusted Git should not execute");
            },
          }),
        testCase.error,
        testCase.name,
      );
    }
  }
  assert.equal(
    verifyLocalActCheckout({ act: "false", gitDirectory: "/attacker-git", workspace: "*" }),
    null,
  );
});

void test("isolates the local Act Git closure and cleans it after use", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-act-git-fixture-"));
  const runGit = (args, input) => {
    const result = spawnSync("git", args, { cwd: fixture, encoding: "utf8", input });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  let store;
  try {
    runGit(["init", "--quiet", "--initial-branch=main"]);
    runGit(["config", "user.name", "SyTUI Test"]);
    runGit(["config", "user.email", "test@example.invalid"]);
    writeFileSync(join(fixture, "tracked.txt"), "first\n");
    runGit(["add", "tracked.txt"]);
    runGit(["commit", "--quiet", "-m", "first"]);
    const previousRevision = runGit(["rev-parse", "HEAD"]);
    writeFileSync(join(fixture, "tracked.txt"), "second\n");
    writeFileSync(join(fixture, "nested.txt"), "nested\n");
    runGit(["add", "tracked.txt", "nested.txt"]);
    runGit(["commit", "--quiet", "-m", "second"]);
    const revision = runGit(["rev-parse", "HEAD"]);
    const tree = runGit(["rev-parse", "HEAD^{tree}"]);
    const unrelatedBlob = runGit(["hash-object", "-w", "--stdin"], "unrelated\n");
    runGit(["update-ref", "refs/heads/unrelated", previousRevision]);
    runGit(["remote", "add", "origin", "https://token:secret@example.invalid/sytui.git"]);
    runGit(["config", "credential.helper", "store"]);
    runGit(["config", "include.path", "/tmp/credentials.inc"]);

    store = createIsolatedGitStore({ repositoryRoot: fixture, sourceRevision: revision });
    assert.equal(store.revision, revision);
    assert.equal(store.tree, tree);
    assert.equal(runGitFromStore(store.root, fixture, ["rev-parse", "HEAD"]), revision);
    assert.equal(runGitFromStore(store.root, fixture, ["rev-parse", "HEAD^{tree}"]), tree);
    assert.equal(runGitFromStore(store.root, fixture, ["status", "--porcelain"]), "");
    const config = readFileSync(join(store.root, "config"), "utf8");
    assert.doesNotMatch(config, /remote|credential|include|secret|token/iu);
    assert.doesNotMatch(config, /core\.worktree|sytui-act-git-fixture/iu);
    assert.equal(statSync(join(store.root, "config")).mode & 0o444, 0o444);
    assert.equal(statSync(join(store.root, "config")).mode & 0o222, 0);
    assert.deepEqual(readdirSync(join(store.root, "refs", "heads")), ["act-source"]);
    assert.equal(existsSync(join(store.root, "packed-refs")), false);
    assert.equal(existsSync(join(store.root, "logs")), false);
    assert.equal(existsSync(join(store.root, "objects", "info")), false);
    assert.equal(existsSync(join(store.root, "objects", "pack")), false);
    assert.equal(store.objectIds.includes(previousRevision), false);
    assert.equal(store.objectIds.includes(unrelatedBlob), false);
    const historyProbe = spawnSync(
      "git",
      ["--git-dir", store.root, "cat-file", "-e", previousRevision],
      { cwd: fixture, encoding: "utf8" },
    );
    assert.notEqual(historyProbe.status, 0);
  } finally {
    store?.cleanup();
    rmSync(fixture, { force: true, recursive: true });
  }
  assert.equal(store === undefined || existsSync(store.root), false);
});

void test("Windows producer job boundary disables Node preload execution", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-node-preload-boundary-"));
  const marker = join(fixture, "preload-ran");
  const preload = join(fixture, "preload.cjs");
  try {
    writeFileSync(preload, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran")`);
    const hostile = spawnSync(process.execPath, ["-e", ""], {
      env: { ...process.env, NODE_OPTIONS: `--require=${preload}` },
    });
    assert.equal(hostile.status, 0);
    assert.equal(existsSync(marker), true);
    rmSync(marker);
    const result = spawnSync(process.execPath, ["-e", ""], {
      env: { ...process.env, NODE_OPTIONS: "", NODE_PATH: "" },
    });
    assert.equal(result.status, 0);
    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("ships every pinned producer identity in the native provenance schema", () => {
  const schema = JSON.parse(
    readFileSync(join(ROOT, "packages/sytui-host-node/native-provenance-schema.json"), "utf8"),
  );
  assert.deepEqual(
    schema.producerToolchains,
    Object.fromEntries(
      Object.keys(schema.producerToolchains).map((target) => [
        target,
        pinnedReleaseToolchainIdentity(ROOT, target),
      ]),
    ),
  );
});

void test("pins CI producer actions, sanitizer, and documentation dependencies", () => {
  const workflowDirectory = join(ROOT, ".github/workflows");
  const workflowFiles = readdirSync(workflowDirectory).filter((file) => /\.ya?ml$/u.test(file));
  assert.ok(workflowFiles.length > 0);
  const actionReferences = workflowFiles.flatMap((file) => {
    const source = readFileSync(join(workflowDirectory, file), "utf8");
    const declarations = source.match(/^[ \t]*(?:-[ \t]*)?uses[ \t]*:/gmu) ?? [];
    const references = collectActionReferences(source);
    assert.equal(references.length, declarations.length, file);
    return references;
  });
  assert.ok(actionReferences.length > 0);
  assertPinnedActionReferences(actionReferences);

  const shorthandFixture = "steps:\n  - uses: actions/checkout@v4\n";
  const shorthandReferences = collectActionReferences(shorthandFixture);
  assert.deepEqual(shorthandReferences, ["actions/checkout@v4"]);
  assert.throws(() => assertPinnedActionReferences(shorthandReferences));

  const workflow = readFileSync(join(workflowDirectory, "ci.yml"), "utf8");
  const rustToolchainSteps = workflow.match(/uses: dtolnay\/rust-toolchain@[0-9a-f]{40}/gu) ?? [];
  const rustToolchainInputs =
    workflow.match(/uses: dtolnay\/rust-toolchain@[0-9a-f]{40}\n\s+with:\n\s+toolchain:/gu) ?? [];
  assert.equal(rustToolchainInputs.length, rustToolchainSteps.length);

  const sanitizerStart = workflow.indexOf("\n  rust-sanitizer:\n");
  const sanitizerEnd = workflow.indexOf("\n  host-runtime:\n", sanitizerStart);
  assert.notEqual(sanitizerStart, -1);
  assert.notEqual(sanitizerEnd, -1);
  const sanitizerJob = workflow.slice(sanitizerStart, sanitizerEnd);
  const nightly = sanitizerJob.match(/toolchain: (nightly-\d{4}-\d{2}-\d{2})/u)?.[1];
  assert.ok(nightly);
  assert.match(sanitizerJob, new RegExp(`cargo \\+${nightly} test`, "u"));

  const docsStart = workflow.indexOf("\n  docs:\n");
  const docsEnd = workflow.indexOf("\n  unicode-contract:\n", docsStart);
  assert.notEqual(docsStart, -1);
  assert.notEqual(docsEnd, -1);
  const docsJob = workflow.slice(docsStart, docsEnd);
  assert.match(docsJob, /python-version: "3\.12\.14"/u);
  assert.match(docsJob, /pip install[^\n]*--require-hashes[^\n]*-r docs\/requirements\.txt/u);

  const lock = readFileSync(join(ROOT, "docs/requirements.txt"), "utf8");
  const directRequirements = readFileSync(join(ROOT, "docs/requirements.in"), "utf8")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  for (const requirement of directRequirements) {
    assert.match(requirement, /^[A-Za-z0-9_.-]+==[^\s]+$/u);
    assert.equal(lock.split(/\r?\n/u).includes(`${requirement} \\`), true, requirement);
  }
  assert.match(lock, /uv pip compile --python-version 3\.12 --universal --generate-hashes/u);
  assert.match(
    lock,
    /^zensical==0\.0\.59 \\\n(?:    --hash=sha256:[0-9a-f]{64} \\\n)+    --hash=sha256:[0-9a-f]{64}$/mu,
  );
  let entryCount = 0;
  let hashCount = 0;
  let inEntry = false;
  for (const line of lock.split(/\r?\n/u)) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    if (/^\s/u.test(line)) {
      assert.equal(inEntry, true, line);
      assert.match(line.trim(), /^--hash=sha256:[0-9a-f]{64}(?: \\)?$/u, line);
      hashCount += 1;
      continue;
    }
    if (inEntry) assert.ok(hashCount > 0);
    assert.match(line, /^[A-Za-z0-9_.-]+==[^\s\\]+ \\$/u, line);
    entryCount += 1;
    inEntry = true;
    hashCount = 0;
  }
  assert.ok(entryCount > 0);
  assert.ok(hashCount > 0);
});
