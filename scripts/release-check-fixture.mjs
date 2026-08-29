import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { CANONICAL_FINDING_ROWS, RELEASE_TASK_IDS } from "./plan-validator.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const EXTENSION_API_SOURCE = "packages/sytui-extension-sdk/src/extension-api.ts";

function hostCargoExecutable() {
  const rustup = spawnSync("rustup", ["which", "cargo"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const rustupCargo = typeof rustup.stdout === "string" ? rustup.stdout.trim() : "";
  if (rustup.status === 0 && isAbsolute(rustupCargo)) return rustupCargo;
  const command = process.platform === "win32" ? "where.exe" : "which";
  const result = spawnSync(command, ["cargo"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const cargo =
    typeof result.stdout === "string" ? result.stdout.split(/\r?\n/u)[0]?.trim() : undefined;
  if (result.status === 0 && typeof cargo === "string" && isAbsolute(cargo)) return cargo;
  throw new Error("Rust fixture requires a host Cargo executable");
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
  if (process.platform === "win32") {
    return process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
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

function writeMinimalPlan(fixture) {
  const tasks = RELEASE_TASK_IDS.map((id, index) => {
    return `### [${id}] Fixture task ${String(index + 1)}\n\n- **Status:** Complete\n- **Depends on:** None\n- **Owner:** fixture\n`;
  });
  const findings = [
    "| Findings | Final disposition | Owning tasks |",
    "| --- | --- | --- |",
    ...CANONICAL_FINDING_ROWS.map((row) => `| ${row.join(" | ")} |`),
  ];
  writeFileSync(join(fixture, "PLAN.md"), `${tasks.join("\n")}\n${findings.join("\n")}\n`);
}

export function writeMinimalReleaseFixture() {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-release-check-"));
  mkdirSync(join(fixture, "packages"), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(fixture, "package.json"));
  cpSync(join(ROOT, ".gitignore"), join(fixture, ".gitignore"));
  for (const file of ["LICENSE", "THIRD-PARTY-NOTICES"]) {
    cpSync(join(ROOT, file), join(fixture, file));
  }
  cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
  cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
  cpSync(join(ROOT, "Cargo.toml"), join(fixture, "Cargo.toml"));
  cpSync(join(ROOT, "Cargo.lock"), join(fixture, "Cargo.lock"));
  for (const directoryName of ["sytui-protocol", "sytui-engine", "sytui-terminal", "sytui-napi"]) {
    const directory = join(fixture, "crates", directoryName);
    mkdirSync(directory, { recursive: true });
    cpSync(join(ROOT, `crates/${directoryName}/Cargo.toml`), join(directory, "Cargo.toml"));
    mkdirSync(join(directory, "src"), { recursive: true });
    writeFileSync(join(directory, "src/lib.rs"), "");
  }
  writeTrustedRustupFixture(fixture);
  cpSync(
    join(ROOT, "packages/sytui/release-metadata.json"),
    join(fixture, "packages/sytui/release-metadata.json"),
  );
  mkdirSync(join(fixture, "spec/sytui"), { recursive: true });
  for (const file of [
    "manifest.json",
    "revision-ledger.json",
    "native-slice-manifest.json",
    "native-revision-ledger.json",
  ]) {
    cpSync(join(ROOT, `spec/sytui/${file}`), join(fixture, `spec/sytui/${file}`));
  }
  mkdirSync(join(fixture, "packages/sytui-extension-sdk/src"), { recursive: true });
  cpSync(
    join(ROOT, "packages/sytui-extension-sdk/src/extension-api.ts"),
    join(fixture, EXTENSION_API_SOURCE),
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

export function runFixtureGit(fixture, args, environment = process.env) {
  const result = spawnSync("git", args, {
    cwd: fixture,
    env: environment,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

export function refreshCargoLock(fixture) {
  const result = spawnSync(
    hostCargoExecutable(),
    ["generate-lockfile", "--manifest-path", join(fixture, "Cargo.toml"), "--offline"],
    {
      cwd: fixture,
      encoding: "utf8",
      env: { ...process.env, CARGO_NET_OFFLINE: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  assert.equal(result.status, 0, result.stderr);
}

export function writeTrustedRustupFixture(fixture, cargoOutput = "cargo 1.85.0 (fixture)\n") {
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
  const dynamicSuffix =
    process.platform === "darwin" ? ".dylib" : process.platform === "win32" ? ".dll" : ".so";
  const cargo = join(binDirectory, `cargo${suffix}`);
  const rustc = join(binDirectory, `rustc${suffix}`);
  const rustdoc = join(binDirectory, `rustdoc${suffix}`);
  const cargoFmt = join(binDirectory, `cargo-fmt${suffix}`);
  const rustfmt = join(binDirectory, `rustfmt${suffix}`);
  const cargoClippy = join(binDirectory, `cargo-clippy${suffix}`);
  const clippyDriver = join(binDirectory, `clippy-driver${suffix}`);
  const rustcDriver = join(toolchainDirectory, "lib", `librustc_driver-fixture${dynamicSuffix}`);
  const sysroot = join(targetSysrootDirectory, "libstd-fixture.rlib");
  const metadataCargo = hostCargoExecutable();
  writeFileSync(
    cargo,
    `#!${process.execPath}
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
if (args[0] === "metadata") {
  const result = spawnSync(${JSON.stringify(metadataCargo)}, args, {
    cwd: process.cwd(),
    encoding: "utf8",
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (typeof result.stdout === "string") process.stdout.write(result.stdout);
  if (typeof result.stderr === "string") process.stderr.write(result.stderr);
  process.exitCode = result.error === undefined ? (result.status ?? 1) : 1;
} else {
  process.stdout.write(${JSON.stringify(cargoOutput)});
}
`,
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

export function writeAggregateCandidate(fixture) {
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
