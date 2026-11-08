import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import nativeProvenanceSchema from "../packages/sytui-host-node/native-provenance-schema.json" with { type: "json" };
import { CANONICAL_FINDING_ROWS, RELEASE_TASK_IDS } from "./plan-validator.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const EXTENSION_API_SOURCE = "packages/sytui-extension-sdk/src/extension-api.ts";

function compareOrdinal(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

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

function rustWorkspaceMembers() {
  const result = spawnSync(
    hostCargoExecutable(),
    [
      "metadata",
      "--manifest-path",
      join(ROOT, "Cargo.toml"),
      "--no-deps",
      "--format-version",
      "1",
      "--locked",
      "--offline",
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const metadata = JSON.parse(result.stdout);
  assert.ok(Array.isArray(metadata.workspace_members));
  const packages = new Map(metadata.packages.map((entry) => [entry.id, entry]));
  return metadata.workspace_members.map((id) => {
    const entry = packages.get(id);
    assert.ok(entry && typeof entry.manifest_path === "string");
    const manifestPath = realpathSync(entry.manifest_path);
    const directory = relative(ROOT, dirname(manifestPath));
    assert.equal(directory.startsWith(".."), false);
    return { directory, directoryName: basename(directory), manifestPath };
  });
}

function fixtureComponentTreeSha256(directory, component, target) {
  const hash = createHash("sha256");
  hash.update(`component\0${component}-${target}\0`);
  const manifest = join(directory, "lib", "rustlib", `manifest-${component}-${target}`);
  const entries = readFileSync(manifest, "utf8")
    .split(/\r?\n/u)
    .filter((entry) => entry !== "")
    .toSorted(compareOrdinal);
  for (const entry of entries) {
    assert.equal(entry.startsWith("file:"), true);
    const relativePath = entry.slice("file:".length);
    hash.update(`file\0${relativePath}\0`);
    hash.update(
      createHash("sha256")
        .update(readFileSync(join(directory, relativePath)))
        .digest("hex"),
    );
    hash.update("\0");
  }
  return hash.digest("hex");
}

function fixtureToolchainTreeSha256(directory, components, target) {
  const hash = createHash("sha256");
  for (const component of components) {
    hash.update(`component\0${component}-${target}\0`);
    hash.update(fixtureComponentTreeSha256(directory, component, target));
    hash.update("\0");
  }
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

const TAILWIND_FIXTURE_ARTIFACTS = [
  "tailwind-compat.json",
  "tailwind-compat-0.5.json",
  "tailwind-compat-0.6.json",
  "tailwind-compat.schema.json",
  "tailwind-compat.schema-0.6.json",
  "tailwind-compatibility-contract.json",
  "tailwind-compatibility-contract-0.5.json",
  "tailwind-compatibility-contract-0.6.json",
  "tailwind-compatibility-contract-0.7.json",
  "tailwind-compatibility-contract-0.8.json",
  "tailwind-compatibility-contract-0.9.json",
  "tailwind-compatibility-contract-0.10.json",
  "tailwind-compatibility-contract-0.11.json",
  "tailwind-compatibility-contract-0.12.json",
  "tailwind-compatibility-contract-0.13.json",
  "tailwind-compatibility-contract-0.14.json",
  "tailwind-compatibility-contract-0.15.json",
  "tailwind-compatibility-contract-0.16.json",
  "tailwind-compatibility-contract-0.17.json",
  "tailwind-compatibility-contract-0.18.json",
  "tailwind-compatibility-contract-0.19.json",
  "tailwind-compatibility-contract-0.20.json",
  "tailwind-compatibility-contract-0.21.json",
  "tailwind-compatibility-contract-0.22.json",
  "tailwind-compatibility-contract-0.23.json",
  "tailwind-compatibility-contract-0.24.json",
  "tailwind-compatibility-contract-0.25.json",
  "tailwind-compatibility-contract-0.26.json",
  "tailwind-compatibility-contract-0.27.json",
  "tailwind-compatibility-contract-0.28.json",
  "tailwind-compatibility-contract-0.29.json",
  "tailwind-compatibility-contract-0.30.json",
  "tailwind-compatibility-contract-0.31.json",
  "tailwind-compatibility-contract-0.32.json",
  "tailwind-compatibility-contract-0.33.json",
  "tailwind-compatibility-contract-0.34.json",
  "tailwind-compatibility-contract-0.35.json",
  "tailwind-compatibility-revision-ledger.json",
  "tailwind-property-order.json",
  "tailwind-terminal-mapping.json",
  "tailwind-terminal-mapping-0.5.json",
  "tailwind-terminal-mapping-0.6.json",
  "tailwind-terminal-mapping-0.7.json",
  "tailwind-terminal-mapping-0.8.json",
  "tailwind-terminal-mapping-0.9.json",
  "tailwind-terminal-mapping-0.10.json",
  "tailwind-terminal-mapping-0.11.json",
  "tailwind-terminal-mapping-0.12.json",
  "tailwind-terminal-mapping-0.13.json",
  "tailwind-terminal-mapping-0.14.json",
  "tailwind-terminal-mapping-0.15.json",
  "tailwind-terminal-mapping-0.17.json",
  "tailwind-terminal-mapping-0.18.json",
  "tailwind-terminal-mapping-0.19.json",
  "tailwind-terminal-mapping-0.20.json",
  "tailwind-terminal-mapping-0.21.json",
  "tailwind-terminal-mapping-0.22.json",
  "tailwind-terminal-mapping-0.24.json",
  "tailwind-terminal-mapping-0.25.json",
  "tailwind-terminal-mapping-0.26.json",
  "tailwind-terminal-mapping-0.27.json",
  "tailwind-terminal-mapping-0.28.json",
  "tailwind-terminal-mapping-0.29.json",
  "tailwind-terminal-mapping-0.30.json",
  "tailwind-terminal-mapping-0.31.json",
  "tailwind-terminal-mapping-0.32.json",
  "tailwind-terminal-mapping-0.33.json",
  "tailwind-terminal-mapping-0.34.json",
  "tailwind-terminal-mapping-0.35.json",
  "tailwind-compat-tailwind-build.html",
  "tailwind-compat-tailwind-docs.html",
  "tailwind-compat-tailwind-responsive.html",
  "tailwind-compat-tailwind-states.html",
  "tailwind-compat-tailwind-theme.css",
  "tailwind-compat-tailwind-utilities.ts",
  "tailwind-compat-tailwind-variants.ts",
  "tailwind-property-order-0.1.json",
  "tailwind-property-order-revision-ledger.json",
];

export function writeMinimalReleaseFixture({ availableNativeCellIds } = {}) {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-release-check-"));
  mkdirSync(join(fixture, "packages"), { recursive: true });
  mkdirSync(join(fixture, "examples"), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(fixture, "package.json"));
  cpSync(join(ROOT, "package-lock.json"), join(fixture, "package-lock.json"));
  cpSync(join(ROOT, ".gitignore"), join(fixture, ".gitignore"));
  cpSync(join(ROOT, "release-plan-public-key.pem"), join(fixture, "release-plan-public-key.pem"));
  for (const file of ["LICENSE", "THIRD-PARTY-NOTICES"]) {
    cpSync(join(ROOT, file), join(fixture, file));
  }
  cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
  cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
  cpSync(join(ROOT, "Cargo.toml"), join(fixture, "Cargo.toml"));
  cpSync(join(ROOT, "Cargo.lock"), join(fixture, "Cargo.lock"));
  for (const {
    directory: relativeDirectory,
    directoryName,
    manifestPath,
  } of rustWorkspaceMembers()) {
    const directory = join(fixture, relativeDirectory);
    mkdirSync(directory, { recursive: true });
    cpSync(manifestPath, join(directory, "Cargo.toml"));
    mkdirSync(join(directory, "src"), { recursive: true });
    writeFileSync(join(directory, "src/lib.rs"), "// fixture\n");
    if (directoryName === "sytui-pyo3") {
      mkdirSync(join(directory, "tests"), { recursive: true });
      cpSync(
        join(ROOT, "crates/sytui-pyo3/tests/sytui_tests.rs"),
        join(directory, "tests/sytui_tests.rs"),
      );
    }
  }
  const trustedToolchain = writeTrustedRustupFixture(fixture);
  cpSync(
    join(ROOT, "packages/sytui/release-metadata.json"),
    join(fixture, "packages/sytui/release-metadata.json"),
  );
  mkdirSync(join(fixture, "spec/sytui"), { recursive: true });
  const unicodeData = join(fixture, "spec/sytui/unicode");
  mkdirSync(unicodeData, { recursive: true });
  for (const file of ["LineBreak-17.0.0.txt", "UNICODE-LICENSE.txt"]) {
    cpSync(join(ROOT, "spec/sytui/unicode", file), join(unicodeData, file));
  }
  const fontData = join(fixture, "crates/sytui-engine/assets/fonts");
  mkdirSync(fontData, { recursive: true });
  for (const file of readdirSync(join(ROOT, "crates/sytui-engine/assets/fonts"))) {
    if (file.startsWith("LICENSE-") && file.endsWith(".txt")) {
      cpSync(join(ROOT, "crates/sytui-engine/assets/fonts", file), join(fontData, file));
    }
  }
  for (const file of TAILWIND_FIXTURE_ARTIFACTS) {
    const target = join(fixture, "spec", file);
    mkdirSync(join(target, ".."), { recursive: true });
    cpSync(join(ROOT, "spec", file), target);
  }
  cpSync(
    join(ROOT, "spec/sytui/styleir-layout-catalog.json"),
    join(fixture, "spec/sytui/styleir-layout-catalog.json"),
  );
  for (const file of [
    "manifest.json",
    "manifest-0.1.json",
    "manifest-0.2.json",
    "manifest-0.3.json",
    "manifest-0.4.json",
    "manifest-0.5.json",
    "manifest-0.6.json",
    "manifest-0.7.json",
    "manifest-0.8.json",
    "manifest-0.9.json",
    "manifest-0.10.json",
    "manifest-0.11.json",
    "manifest-0.12.json",
    "manifest-0.13.json",
    "revision-ledger.json",
    "native-slice-manifest.json",
    "native-slice-manifest-0.1.json",
    "native-slice-manifest-0.2.json",
    "native-slice-manifest-0.3.json",
    "native-slice-manifest-0.4.json",
    "native-slice-manifest-0.5.json",
    "native-slice-manifest-0.6.json",
    "native-slice-manifest-0.7.json",
    "native-slice-manifest-0.8.json",
    "native-slice-manifest-0.9.json",
    "native-slice-manifest-0.10.json",
    "native-slice-manifest-0.11.json",
    "native-slice-manifest-0.12.json",
    "native-slice-manifest-0.13.json",
    "native-slice-manifest-0.14.json",
    "native-slice-manifest-0.15.json",
    "native-revision-ledger.json",
    "child-vt-surface-manifest.json",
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
  for (const path of [
    "packages/sytui-host-node/native-dependency-inventory.json",
    "packages/sytui-host-node/native-license-sources.json",
    "packages/sytui-host-node/native-provenance-schema.json",
    "packages/sytui-host-node/scripts/build-native.mjs",
    "packages/sytui-host-node/scripts/gnu-producer-linker.sh",
    "packages/sytui-host-node/scripts/native-producer.mjs",
    "packages/sytui-host-node/scripts/native-aggregate.mjs",
    "packages/sytui/scripts/native-provenance.mjs",
    "packages/sytui/scripts/native-provenance-inventory.mjs",
    "packages/sytui/scripts/native-provenance-schema.mjs",
    "packages/sytui/scripts/native-provenance-format.mjs",
    "scripts/release-toolchain.mjs",
    "scripts/windows-producer.mjs",
    "scripts/local-act-checkout.mjs",
  ]) {
    const target = join(fixture, path);
    mkdirSync(join(target, ".."), { recursive: true });
    cpSync(join(ROOT, path), target);
  }
  const fixtureProvenanceSchemaPath = join(
    fixture,
    "packages/sytui-host-node/native-provenance-schema.json",
  );
  const fixtureProvenanceSchema = JSON.parse(readFileSync(fixtureProvenanceSchemaPath, "utf8"));
  const releaseToolchain = JSON.parse(
    readFileSync(join(fixture, "release-toolchain.json"), "utf8"),
  );
  const pinnedHost = releaseToolchain.hosts[trustedToolchain.target];
  assert.ok(pinnedHost);
  for (const [target, pinnedTarget] of Object.entries(releaseToolchain.targets)) {
    if (pinnedTarget.host !== trustedToolchain.target) continue;
    fixtureProvenanceSchema.producerToolchains[target] = {
      channel: releaseToolchain.channel,
      host: pinnedTarget.host,
      target,
      cargoSha256: pinnedHost.cargoSha256,
      rustcSha256: pinnedHost.rustcSha256,
      sysroot: `${releaseToolchain.channel}-${pinnedTarget.host}`,
      toolchainTreeSha256: pinnedHost.toolchainTreeSha256,
      targetRustStdTreeSha256: pinnedTarget.targetRustStdTreeSha256,
    };
  }
  writeFileSync(fixtureProvenanceSchemaPath, `${JSON.stringify(fixtureProvenanceSchema)}\n`);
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
  for (const directoryName of ["sytui-agent-console", "sytui-pty-smoke", "sytui-showcase"]) {
    const target = join(fixture, "examples", directoryName);
    mkdirSync(target, { recursive: true });
    cpSync(join(ROOT, `examples/${directoryName}/package.json`), join(target, "package.json"));
  }
  writeAggregateCandidate(fixture, { availableCellIds: availableNativeCellIds });
  initializeGitFixture(fixture);
  return realpathSync(fixture);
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
  const result = spawnSync("git", ["-c", "maintenance.auto=false", ...args], {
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
    `#!${process.execPath}
import { resolve } from "node:path";
const args = process.argv.slice(2);
process.stdout.write(args[0] === "--print" && args[1] === "sysroot" ? resolve(import.meta.dirname, "..") + "\\n" : "rustc 1.85.0 (fixture)\\n");
`,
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
  writeFileSync(
    join(rustlibDirectory, "components"),
    `clippy-preview-${target}\ncargo-${target}\nrust-std-${target}\nrustfmt-preview-${target}\nrustc-${target}\n`,
  );
  mkdirSync(join(rustupHome, "update-hashes"), { recursive: true });
  const provenancePath = join(fixture, "release-toolchain.json");
  const provenance = JSON.parse(readFileSync(provenancePath, "utf8"));
  provenance.rustupHome = "root";
  provenance.hosts[target] = {
    cargoSha256: createHash("sha256").update(readFileSync(cargo)).digest("hex"),
    rustcSha256: createHash("sha256").update(readFileSync(rustc)).digest("hex"),
    toolchainTreeSha256: fixtureToolchainTreeSha256(
      toolchainDirectory,
      provenance.hostComponents,
      target,
    ),
  };
  provenance.targets[target] = {
    host: target,
    targetRustStdTreeSha256: fixtureComponentTreeSha256(toolchainDirectory, "rust-std", target),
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

function fixtureDigestBytes(path, bytes) {
  return {
    path,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
  };
}

function fixtureFileRecord(fixture, path) {
  return fixtureDigestBytes(path, readFileSync(join(fixture, path)));
}

function writeFixtureSourceFile(directory, path, bytes) {
  const target = join(directory, path);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, bytes);
}

function fixtureSourceManifest(config, cell, artifact, symbol, load, reproducibility) {
  return {
    schemaVersion: config.schemaVersion,
    packageName: config.packageName,
    crate: config.crate,
    runtimeAbi: config.runtimeAbi,
    artifactDirectory: config.artifactDirectory,
    compatibilityArtifact: config.compatibilityArtifact,
    install: config.install,
    cells: config.cells,
    artifacts: config.cells.map((candidate) =>
      candidate.id === cell.id
        ? {
            cell: candidate.id,
            target: candidate.target,
            artifact: candidate.artifact,
            attestation: candidate.attestation,
            sha256: artifact.sha256,
            bytes: artifact.bytes,
            available: true,
          }
        : {
            cell: candidate.id,
            target: candidate.target,
            artifact: candidate.artifact,
            attestation: candidate.attestation,
            sha256: null,
            bytes: null,
            available: false,
          },
    ),
    aggregate: false,
    built: {
      cell: cell.id,
      target: cell.target,
      profile: "release",
      artifact,
      compatibilityArtifact: cell.artifact === config.compatibilityArtifact ? artifact : null,
      symbol,
      reproducibility: reproducibility.rebuild,
      load,
    },
  };
}

function fixtureSourceChecksums(config, cell, artifact) {
  return {
    schemaVersion: config.schemaVersion,
    algorithm: "sha256",
    artifacts: [artifact],
    cells: [
      {
        cell: cell.id,
        target: cell.target,
        artifact: cell.artifact,
        attestation: cell.attestation,
        sha256: artifact.sha256,
        bytes: artifact.bytes,
        available: true,
      },
    ],
  };
}

function fixtureSourceProvenance({
  fixture,
  config,
  cell,
  artifact,
  sourceNotices,
  symbol,
  load,
  cellBuild,
  reproducibility,
}) {
  return {
    schemaVersion: nativeProvenanceSchema.buildProvenanceSchemaVersion,
    packageName: nativeProvenanceSchema.packageName,
    crate: nativeProvenanceSchema.crate,
    runtimeAbi: nativeProvenanceSchema.runtimeAbi,
    cell: cell.id,
    target: cell.target,
    profile: "release",
    attestation: cell.attestation,
    artifact,
    source: {
      config: fixtureFileRecord(fixture, "packages/sytui-host-node/native-artifacts.json"),
      cargoLock: fixtureFileRecord(fixture, "Cargo.lock"),
    },
    toolchain: { rustc: null },
    reproducibility,
    notices: sourceNotices,
    glibc: fixtureGlibc(cell.target),
    symbol,
    load,
    build: cellBuild,
    install: config.install,
  };
}

function fixtureSourceAttestation({
  fixture,
  cell,
  bytes,
  artifact,
  source,
  sourceManifestRecord,
  sourceChecksumsRecord,
  sourceProvenanceRecord,
  cellBuild,
  sourceRevision,
  sourceTreeSha256,
  nativeBuildInputs,
}) {
  const nativeManifest = JSON.parse(
    readFileSync(join(fixture, "spec/sytui/native-slice-manifest.json"), "utf8"),
  );
  const specManifest = JSON.parse(readFileSync(join(fixture, "spec/sytui/manifest.json"), "utf8"));
  return {
    schemaVersion: nativeProvenanceSchema.schemaVersion,
    packageName: nativeProvenanceSchema.packageName,
    crate: nativeProvenanceSchema.crate,
    artifact: cell.artifact,
    size: bytes.byteLength,
    sha256: artifact.sha256,
    cell,
    target: { triple: cell.target, platform: cell.os, arch: cell.arch, libc: cell.libc },
    nodeApi: {
      abi: nativeProvenanceSchema.runtimeAbi,
      version: nativeProvenanceSchema.nativeApiVersion,
    },
    sourceRevision,
    sourceTreeSha256,
    nativeBuildInputs,
    source,
    spec: {
      contractId: nativeManifest.contractId,
      contractRevision: nativeManifest.revision,
      specRevision: nativeManifest.specRevision,
      nativeManifestDigest: nativeManifest.manifestDigest,
      specManifestDigest: specManifest.manifestDigest,
    },
    dependencyInventorySha256: JSON.parse(
      readFileSync(
        join(fixture, "packages/sytui-host-node/native-dependency-inventory.json"),
        "utf8",
      ),
    ).inventorySha256,
    noticeSha256: fixtureFileRecord(fixture, "THIRD-PARTY-NOTICES").sha256,
    noticeFiles: [fixtureFileRecord(fixture, "THIRD-PARTY-NOTICES")],
    manifestSha256: sourceManifestRecord.sha256,
    checksumsSha256: sourceChecksumsRecord.sha256,
    nativeBuildProvenanceSha256: sourceProvenanceRecord.sha256,
    build: cellBuild,
    buildRecords: {
      manifest: sourceManifestRecord,
      checksums: sourceChecksumsRecord,
      provenance: sourceProvenanceRecord,
    },
  };
}

function writeFixtureCellInput({
  fixture,
  config,
  sourceRoot,
  sourceRevision,
  source,
  sourceNotices,
  symbol,
  load,
  sourceTreeSha256,
  nativeBuildInputs,
}) {
  const cellBuild = fixtureBuild(fixture, config.cell.target);
  const reproducibility = fixtureReproducibility(config.sha256);
  const sourceManifest = fixtureSourceManifest(
    config.config,
    config.cell,
    config.artifact,
    symbol,
    load,
    reproducibility,
  );
  const sourceManifestBytes = Buffer.from(`${JSON.stringify(sourceManifest)}\n`);
  const sourceManifestRecord = fixtureDigestBytes(
    nativeProvenanceSchema.paths.buildRecords.manifest,
    sourceManifestBytes,
  );
  const sourceChecksums = fixtureSourceChecksums(config.config, config.cell, config.artifact);
  const sourceChecksumsBytes = Buffer.from(`${JSON.stringify(sourceChecksums)}\n`);
  const sourceChecksumsRecord = fixtureDigestBytes(
    nativeProvenanceSchema.paths.buildRecords.checksums,
    sourceChecksumsBytes,
  );
  const sourceProvenance = fixtureSourceProvenance({
    fixture,
    config: config.config,
    cell: config.cell,
    artifact: config.artifact,
    sourceNotices,
    symbol,
    load,
    cellBuild,
    reproducibility,
  });
  const sourceProvenanceBytes = Buffer.from(`${JSON.stringify(sourceProvenance)}\n`);
  const sourceProvenanceRecord = fixtureDigestBytes(
    nativeProvenanceSchema.paths.buildRecords.provenance,
    sourceProvenanceBytes,
  );
  const sourceAttestation = fixtureSourceAttestation({
    fixture,
    cell: config.cell,
    bytes: config.bytes,
    artifact: config.artifact,
    source,
    sourceManifestRecord,
    sourceChecksumsRecord,
    sourceProvenanceRecord,
    cellBuild,
    sourceRevision,
    sourceTreeSha256,
    nativeBuildInputs,
  });
  const sourceAttestationBytes = Buffer.from(`${JSON.stringify(sourceAttestation)}\n`);
  const inputDirectory = join(sourceRoot, `sytui-native-${config.cell.id}`);
  writeFixtureSourceFile(inputDirectory, config.cell.artifact, config.bytes);
  writeFixtureSourceFile(
    inputDirectory,
    `${config.cell.artifact}.sha256`,
    Buffer.from(`${config.artifact.sha256}  ${config.cell.artifact}\n`),
  );
  writeFixtureSourceFile(inputDirectory, config.cell.attestation, sourceAttestationBytes);
  writeFixtureSourceFile(
    inputDirectory,
    nativeProvenanceSchema.paths.buildRecords.manifest,
    sourceManifestBytes,
  );
  writeFixtureSourceFile(
    inputDirectory,
    nativeProvenanceSchema.paths.buildRecords.checksums,
    sourceChecksumsBytes,
  );
  writeFixtureSourceFile(
    inputDirectory,
    nativeProvenanceSchema.paths.buildRecords.provenance,
    sourceProvenanceBytes,
  );
  const compatibilityAttestation =
    config.cell.artifact === config.config.compatibilityArtifact
      ? fixtureDigestBytes(
          nativeProvenanceSchema.paths.compatibilityAttestation,
          sourceAttestationBytes,
        )
      : null;
  if (compatibilityAttestation !== null) {
    writeFixtureSourceFile(
      inputDirectory,
      nativeProvenanceSchema.paths.compatibilityAttestation,
      sourceAttestationBytes,
    );
  }
  const input = {
    artifact: fixtureDigestBytes(config.cell.artifact, config.bytes),
    attestation: fixtureDigestBytes(config.cell.attestation, sourceAttestationBytes),
    artifactChecksum: fixtureDigestBytes(
      `${config.cell.artifact}.sha256`,
      Buffer.from(`${config.artifact.sha256}  ${config.cell.artifact}\n`),
    ),
    manifest: sourceManifestRecord,
    checksums: sourceChecksumsRecord,
    provenance: sourceProvenanceRecord,
    compatibilityAttestation,
  };
  const finalRecord = {
    cell: config.cell.id,
    target: config.cell.target,
    artifact: config.cell.artifact,
    attestation: config.cell.attestation,
    sha256: config.artifact.sha256,
    bytes: config.artifact.bytes,
    available: true,
  };
  const provenanceCell = {
    schemaVersion: nativeProvenanceSchema.buildProvenanceSchemaVersion,
    packageName: nativeProvenanceSchema.packageName,
    crate: nativeProvenanceSchema.crate,
    runtimeAbi: nativeProvenanceSchema.runtimeAbi,
    cell: config.cell.id,
    target: config.cell.target,
    profile: "release",
    attestation: config.cell.attestation,
    artifact: config.artifact,
    source: {
      config: fixtureFileRecord(fixture, "packages/sytui-host-node/native-artifacts.json"),
      cargoLock: fixtureFileRecord(fixture, "Cargo.lock"),
    },
    toolchain: { rustc: null },
    reproducibility,
    notices: sourceNotices,
    glibc: fixtureGlibc(config.cell.target),
    symbol,
    load,
    build: cellBuild,
    install: config.config.install,
    input,
  };
  return { artifact: config.artifact, finalRecord, input, provenanceCell };
}

function writeFixtureAggregateOutput({
  config,
  packageRoot,
  outputDirectory,
  sourceRoot,
  artifacts,
  checksums,
  provenanceCells,
  source,
  sourceNotices,
  symbol,
  load,
  install,
}) {
  const includedCells = config.cells.filter((cell) =>
    artifacts.some((record) => record.cell === cell.id && record.available),
  );
  const firstCell = includedCells[0];
  const firstArtifact = artifacts.find((record) => record.cell === firstCell?.id);
  if (firstCell === undefined || firstArtifact === undefined) {
    throw new Error("fixture native aggregate has no first cell");
  }
  const manifest = {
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
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest)}\n`);
  const checksumsDocument = {
    schemaVersion: config.schemaVersion,
    algorithm: "sha256",
    artifacts: artifacts
      .filter((record) => record.available)
      .map(({ artifact, sha256, bytes }) => ({ path: artifact, sha256, bytes })),
    cells: checksums,
  };
  const checksumsBytes = Buffer.from(`${JSON.stringify(checksumsDocument)}\n`);
  const aggregateProvenance = {
    schemaVersion: nativeProvenanceSchema.buildProvenanceSchemaVersion,
    packageName: nativeProvenanceSchema.packageName,
    crate: nativeProvenanceSchema.crate,
    runtimeAbi: nativeProvenanceSchema.runtimeAbi,
    aggregate: true,
    cell: firstCell.id,
    target: firstCell.target,
    profile: "release",
    source,
    toolchain: { rustc: null },
    reproducibility: fixtureReproducibility(firstArtifact.sha256),
    notices: sourceNotices,
    glibc: fixtureGlibc(firstCell.target),
    artifact: {
      path: firstArtifact.artifact,
      sha256: firstArtifact.sha256,
      bytes: firstArtifact.bytes,
    },
    cells: provenanceCells,
    symbol,
    load,
    install,
  };
  const provenanceBytes = Buffer.from(`${JSON.stringify(aggregateProvenance)}\n`);
  for (const cell of includedCells) {
    const artifactPath = join(packageRoot, cell.artifact);
    writeFileSync(
      artifactPath,
      readFileSync(join(sourceRoot, `sytui-native-${cell.id}`, cell.artifact)),
    );
    writeFileSync(
      `${artifactPath}.sha256`,
      `${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}  ${cell.artifact}\n`,
    );
  }
  writeFileSync(join(outputDirectory, "manifest.json"), manifestBytes);
  writeFileSync(join(outputDirectory, "checksums.json"), checksumsBytes);
  writeFileSync(join(outputDirectory, "provenance.json"), provenanceBytes);
  for (const cell of includedCells) {
    const sourceAttestationPath = join(sourceRoot, `sytui-native-${cell.id}`, cell.attestation);
    const attestation = {
      ...JSON.parse(readFileSync(sourceAttestationPath, "utf8")),
      buildRecords: {
        manifest: fixtureDigestBytes(
          nativeProvenanceSchema.paths.buildRecords.manifest,
          manifestBytes,
        ),
        checksums: fixtureDigestBytes(
          nativeProvenanceSchema.paths.buildRecords.checksums,
          checksumsBytes,
        ),
        provenance: fixtureDigestBytes(
          nativeProvenanceSchema.paths.buildRecords.provenance,
          provenanceBytes,
        ),
      },
      manifestSha256: createHash("sha256").update(manifestBytes).digest("hex"),
      checksumsSha256: createHash("sha256").update(checksumsBytes).digest("hex"),
      nativeBuildProvenanceSha256: createHash("sha256").update(provenanceBytes).digest("hex"),
    };
    writeFileSync(join(packageRoot, cell.attestation), `${JSON.stringify(attestation)}\n`);
  }
  const compatibilityCell = includedCells.find(
    (cell) => cell.artifact === config.compatibilityArtifact,
  );
  if (compatibilityCell !== undefined) {
    writeFileSync(
      join(outputDirectory, "provenance-attestation.json"),
      readFileSync(join(packageRoot, compatibilityCell.attestation)),
    );
  }
}

export function writeAggregateCandidate(
  fixture,
  {
    availableCellIds,
    sourceRevision = "a".repeat(40),
    sourceTreeSha256 = "a".repeat(64),
    nativeBuildInputs = nativeProvenanceSchema.paths.requiredNativeBuildInputs.map((path) =>
      fixtureFileRecord(fixture, path),
    ),
  } = {},
) {
  const config = JSON.parse(
    readFileSync(join(fixture, "packages/sytui-host-node/native-artifacts.json"), "utf8"),
  );
  const selectedIds = new Set(availableCellIds ?? config.cells.map((cell) => cell.id));
  const includedCells = config.cells.filter((cell) => selectedIds.has(cell.id));
  if (
    includedCells.length === 0 ||
    includedCells.length !== selectedIds.size ||
    (availableCellIds !== undefined && availableCellIds.length !== selectedIds.size)
  ) {
    throw new Error("fixture available cells must be distinct declared catalog entries");
  }
  const packageRoot = join(fixture, "packages/sytui-host-node");
  const outputDirectory = join(packageRoot, config.artifactDirectory);
  mkdirSync(outputDirectory, { recursive: true });
  const sourceRoot = join(packageRoot, ".native-cells");
  const source = Object.fromEntries(
    Object.entries(nativeProvenanceSchema.paths.attestationSource).map(([field, path]) => [
      field,
      fixtureFileRecord(fixture, path),
    ]),
  );
  const sourceNotices = {
    required: true,
    files: nativeProvenanceSchema.paths.provenanceNoticeFiles.map((path) =>
      fixtureFileRecord(fixture, path),
    ),
  };
  const symbol = { tool: "fixture", symbol: nativeProvenanceSchema.nativeSymbol };
  const load = { performed: false, reason: "fixture" };
  const install = { ...config.install };
  const cellResults = includedCells.map((cell) => {
    const bytes = Buffer.from(`fixture-${cell.id}`);
    const artifact = fixtureDigestBytes(cell.artifact, bytes);
    return writeFixtureCellInput({
      fixture,
      config: { config, cell, artifact, bytes, sha256: artifact.sha256 },
      sourceRoot,
      sourceRevision,
      sourceTreeSha256,
      nativeBuildInputs,
      source,
      sourceNotices,
      symbol,
      load,
    });
  });
  const includedRecords = new Map(
    cellResults.map(({ finalRecord }) => [finalRecord.cell, finalRecord]),
  );
  const artifacts = config.cells.map(
    (cell) =>
      includedRecords.get(cell.id) ?? {
        cell: cell.id,
        target: cell.target,
        artifact: cell.artifact,
        attestation: cell.attestation,
        sha256: null,
        bytes: null,
        available: false,
      },
  );
  const checksums = artifacts.map((record) => ({ ...record }));
  const provenanceCells = cellResults.map(({ provenanceCell }) => provenanceCell);
  writeFixtureAggregateOutput({
    config,
    packageRoot,
    outputDirectory,
    sourceRoot,
    artifacts,
    checksums,
    provenanceCells,
    source: {
      config: fixtureFileRecord(fixture, "packages/sytui-host-node/native-artifacts.json"),
      cargoLock: fixtureFileRecord(fixture, "Cargo.lock"),
    },
    sourceNotices,
    symbol,
    load,
    install,
  });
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

function fixtureBuild(fixture, target) {
  const schema = JSON.parse(
    readFileSync(join(fixture, "packages/sytui-host-node/native-provenance-schema.json"), "utf8"),
  );
  const toolchain = schema.producerToolchains[target];
  assert.ok(toolchain);
  return {
    producer: nativeProvenanceSchema.build.producer,
    profile: "release",
    sourceDateEpoch: "0",
    incremental: false,
    target,
    cargoPackage: nativeProvenanceSchema.crate,
    cargoArgs: [...nativeProvenanceSchema.build.cargoArgs, target],
    cargo: { ...nativeProvenanceSchema.build.cargo },
    toolchain,
    linker: fixtureLinker(target),
  };
}

function fixtureLinker(target) {
  const windowsTarget = nativeProvenanceSchema.build.windowsMsvc.targets[target];
  if (windowsTarget === undefined) {
    const darwinConfiguration = nativeProvenanceSchema.build.darwinApple;
    const darwinTargetArch =
      target === "aarch64-apple-darwin" ? "arm64" : target === "x86_64-apple-darwin" ? "x64" : null;
    if (darwinTargetArch !== null) {
      const files = darwinConfiguration.requiredFiles.map((path) => ({
        path,
        sha256: "a".repeat(64),
        bytes: 1,
      }));
      const hash = createHash("sha256");
      for (const file of files)
        hash.update(`${file.path}\0${file.sha256}\0${String(file.bytes)}\0`);
      const signatures = darwinConfiguration.signatureFiles.map((path) => ({
        path,
        identifier: "com.apple.fixture",
        teamIdentifier: "not set",
        cdhash: "b".repeat(40),
        authority: "Software Signing",
      }));
      return {
        kind: "apple-clang",
        targetArch: darwinTargetArch,
        xcode: { kind: "xcode", version: "16.4", build: "16F6" },
        sdk: { name: darwinConfiguration.sdk, version: "15.5", build: "24F74" },
        signatures,
        files,
        sha256: hash.digest("hex"),
      };
    }
    return (
      nativeProvenanceSchema.build.cargo.gnuTargetConfigurations[target] ??
      nativeProvenanceSchema.build.cargo.targetConfigurations[target] ??
      null
    );
  }
  const files = [
    ...nativeProvenanceSchema.build.windowsMsvc.driverFiles.map((name) => `bin/${name}`),
    ...nativeProvenanceSchema.build.windowsMsvc.msvcLibraries.map((name) => `lib/msvc/${name}`),
    ...nativeProvenanceSchema.build.windowsMsvc.sdkUmLibraries.map((name) => `lib/um/${name}`),
    ...nativeProvenanceSchema.build.windowsMsvc.sdkUcrtLibraries.map((name) => `lib/ucrt/${name}`),
  ]
    .toSorted(compareOrdinal)
    .map((path) => ({ path, sha256: "a".repeat(64), bytes: 1 }));
  const hash = createHash("sha256");
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\0${String(file.bytes)}\0`);
  const signatures = nativeProvenanceSchema.build.windowsMsvc.driverFiles
    .map((name) => ({
      path: `bin/${name}`,
      subject: "CN=Microsoft Corporation, O=Microsoft Corporation, C=US",
      signerSha256: "b".repeat(64),
      rootSha256: nativeProvenanceSchema.build.windowsMsvc.codeSigning.rootSha256[0],
    }))
    .toSorted(({ path: left }, { path: right }) => compareOrdinal(left, right));
  return {
    kind: "windows-msvc",
    targetArch: windowsTarget.arch,
    toolsetVersion: "14.40.33807",
    sdkVersion: "10.0.26100.0",
    signatures,
    files,
    sha256: hash.digest("hex"),
  };
}

function fixtureGlibc(target) {
  const configuration = nativeProvenanceSchema.build.cargo.gnuTargetConfigurations[target];
  return configuration === undefined
    ? null
    : {
        family: "glibc",
        baseline: configuration.producer.glibcBaseline,
        maximumRequired: configuration.producer.glibcBaseline,
      };
}

function fixtureReproducibility(sha256) {
  return {
    sourceDateEpoch: "0",
    incremental: false,
    pathRemapPrefix: "/sytui",
    rebuild: { checked: true, sha256 },
  };
}
