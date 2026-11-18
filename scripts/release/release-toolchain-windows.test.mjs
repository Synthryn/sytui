import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { assertHermeticBuildEnvironment } from "../../packages/sytui/scripts/build-native-environment.mjs";
import { cargoTargetLinkerEnvironment } from "../../packages/sytui/scripts/build-native-config.mjs";
import {
  lockWindowsProducerFiles,
  snapshotWindowsMsvcProducer,
  windowsProducerExecutableEnvironment,
  windowsProducerLibraryEnvironment,
} from "../build/windows-producer.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const NATIVE_PROVENANCE_SCHEMA = JSON.parse(
  readFileSync(join(ROOT, "packages/sytui/native-provenance-schema.json"), "utf8"),
);

function symlinkDirectoryType() {
  return process.platform === "win32" ? "junction" : "dir";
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
