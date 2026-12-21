import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseAllDocuments } from "yaml";
import { createOwnedDirectory } from "./owned-temporary-directory.mjs";
import { writeAggregateCandidate } from "./release-check-fixture-aggregate.mjs";
const ROOT = resolve(import.meta.dirname, "../..");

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

/** Applies `edit` to the project lock document (importers) of the fixture's pnpm-lock.yaml. */
export function editFixtureLockfile(fixture, edit) {
  const path = join(fixture, "pnpm-lock.yaml");
  const documents = parseAllDocuments(readFileSync(path, "utf8"));
  const project = documents.findLast((document) => document.has("importers"));
  const lockfile = project.toJS();
  edit(lockfile);
  project.contents = project.createNode(lockfile);
  writeFileSync(path, documents.map((document) => String(document)).join("---\n"));
}

export function writeMinimalReleaseFixture({ availableNativeCellIds } = {}) {
  const fixture = createOwnedDirectory("sytui-release-check-");
  mkdirSync(join(fixture, "packages"), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(fixture, "package.json"));
  cpSync(join(ROOT, "pnpm-lock.yaml"), join(fixture, "pnpm-lock.yaml"));
  cpSync(join(ROOT, "pnpm-workspace.yaml"), join(fixture, "pnpm-workspace.yaml"));
  cpSync(join(ROOT, ".gitignore"), join(fixture, ".gitignore"));
  for (const file of ["LICENSE", "THIRD-PARTY-NOTICES"]) {
    cpSync(join(ROOT, file), join(fixture, file));
  }
  cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
  cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
  cpSync(join(ROOT, "Cargo.toml"), join(fixture, "Cargo.toml"));
  cpSync(join(ROOT, "Cargo.lock"), join(fixture, "Cargo.lock"));
  for (const { directory: relativeDirectory, manifestPath } of rustWorkspaceMembers()) {
    const directory = join(fixture, relativeDirectory);
    mkdirSync(directory, { recursive: true });
    cpSync(manifestPath, join(directory, "Cargo.toml"));
    mkdirSync(join(directory, "src"), { recursive: true });
    writeFileSync(join(directory, "src/lib.rs"), "// fixture\n");
  }
  const trustedToolchain = writeTrustedRustupFixture(fixture);
  cpSync(
    join(ROOT, "packages/sytui/release-metadata.json"),
    join(fixture, "packages/sytui/release-metadata.json"),
  );
  cpSync(join(ROOT, "spec"), join(fixture, "spec"), { recursive: true });
  const fontData = join(fixture, "crates/sytui-engine-text/assets/fonts");
  mkdirSync(fontData, { recursive: true });
  for (const file of readdirSync(join(ROOT, "crates/sytui-engine-text/assets/fonts"))) {
    if (file.startsWith("LICENSE-") && file.endsWith(".txt")) {
      cpSync(join(ROOT, "crates/sytui-engine-text/assets/fonts", file), join(fontData, file));
    }
  }
  cpSync(
    join(ROOT, "packages/sytui/native-artifacts.json"),
    join(fixture, "packages/sytui/native-artifacts.json"),
  );
  for (const path of [
    "packages/sytui/native-dependency-inventory.json",
    "packages/sytui/native-license-sources.json",
    "packages/sytui/native-provenance-schema.json",
    "packages/sytui/scripts/build-native.mjs",
    "packages/sytui/scripts/build-native-config.mjs",
    "packages/sytui/scripts/build-native-environment.mjs",
    "packages/sytui/scripts/gnu-producer-linker.sh",
    "packages/sytui/scripts/native-producer.mjs",
    "packages/sytui/scripts/native-aggregate.mjs",
    "packages/sytui/scripts/native-aggregate-inputs.mjs",
    "packages/sytui/scripts/native-provenance.mjs",
    "packages/sytui/scripts/native-provenance-inventory.mjs",
    "scripts/release/owned-temporary-directory.mjs",
    "scripts/lib/canonical-json.mjs",
    "packages/sytui/scripts/native-provenance-schema.mjs",
    "packages/sytui/scripts/native-provenance-schema-cell.mjs",
    "packages/sytui/scripts/native-provenance-schema-aggregate.mjs",
    "packages/sytui/scripts/native-provenance-build-inputs.mjs",
    "packages/sytui/scripts/native-provenance-format.mjs",
    "scripts/release/release-toolchain.mjs",
    "scripts/release/release-toolchain-commands.mjs",
    "scripts/build/windows-producer.mjs",
  ]) {
    const target = join(fixture, path);
    mkdirSync(join(target, ".."), { recursive: true });
    cpSync(join(ROOT, path), target);
  }
  const fixtureProvenanceSchemaPath = join(fixture, "packages/sytui/native-provenance-schema.json");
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
  for (const entry of Object.values(readPackageDirectories())) {
    const target = join(fixture, "packages", entry.directoryName);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "package.json"), `${JSON.stringify(entry.manifest)}\n`);
    cpSync(join(ROOT, "LICENSE"), join(target, "LICENSE"));
    cpSync(join(ROOT, "THIRD-PARTY-NOTICES"), join(target, "THIRD-PARTY-NOTICES"));
  }
  mkdirSync(join(fixture, "showcase"), { recursive: true });
  cpSync(join(ROOT, "showcase/package.json"), join(fixture, "showcase/package.json"));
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

const lockedPackageName = (block) => /^name = "([^"]+)"/mu.exec(block)[1];

// Registers a dependency-free local path crate in the fixture Cargo.lock so `--locked` metadata
// accepts it; regenerating the lock would need a warm registry cache.
export function addLockedPathCrate(fixture, name, dependent) {
  const lockPath = join(fixture, "Cargo.lock");
  const [header, ...blocks] = readFileSync(lockPath, "utf8").split("\n[[package]]\n");
  const unsorted = blocks.map((block) => {
    if (lockedPackageName(block) !== dependent) return block;
    const match = /dependencies = \[\n([^\]]*)\]/u.exec(block);
    const entries = [...match[1].split("\n").filter(Boolean), ` "${name}",`].toSorted();
    return block.replace(match[0], `dependencies = [\n${entries.join("\n")}\n]`);
  });
  const updated = [...unsorted, `name = "${name}"\nversion = "0.0.0"\n`].toSorted((left, right) =>
    lockedPackageName(left) < lockedPackageName(right) ? -1 : 1,
  );
  writeFileSync(lockPath, [header, ...updated].join("\n[[package]]\n"));
}

function writeFixtureComponentManifests({
  rustlibDirectory,
  target,
  suffix,
  rustcDriver,
  sysroot,
}) {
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
}

export function writeTrustedRustupFixture(fixture, cargoOutput = "cargo 1.100.1 (fixture)\n") {
  const target = hostTarget();
  const channel = "1.100.1";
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
process.stdout.write(args[0] === "--print" && args[1] === "sysroot" ? resolve(import.meta.dirname, "..") + "\\n" : "rustc 1.100.1 (fixture)\\n");
`,
  );
  for (const executable of [rustdoc, cargoFmt, rustfmt, cargoClippy, clippyDriver]) {
    writeFileSync(
      executable,
      `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(`${executable.split("/").at(-1)} 1.100.1 (fixture)\n`)});\n`,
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
  writeFixtureComponentManifests({ rustlibDirectory, target, suffix, rustcDriver, sysroot });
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

function readPackageDirectories() {
  const metadata = JSON.parse(
    readFileSync(join(ROOT, "packages/sytui/release-metadata.json"), "utf8"),
  );
  return Object.fromEntries(
    metadata.packageSet.packageNames.map((name) => {
      const directoryName = name.replace("@synthryn/", "");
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
