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
  rmSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  assertNativeArtifactHasNoProducerPaths,
  assertNativeProducerRuntime,
  authenticateMuslLinkerClosure,
  buildEnvironment,
} from "../packages/sytui-host-node/scripts/build-native.mjs";
import { writeTrustedRustupFixture } from "./release-check-fixture.mjs";
import {
  assertPinnedProducerCommands,
  pinnedReleaseToolchainIdentity,
  resolvePinnedReleaseToolchain,
  snapshotPinnedReleaseToolchain,
  verifyPinnedReleaseToolchain,
} from "./release-toolchain.mjs";

const ROOT = resolve(import.meta.dirname, "..");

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
    for (const path of [repositoryRoot, cargoHome, targetRoot, toolchainRoot]) {
      mkdirSync(path, { recursive: true });
    }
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
      const path = join(fakeBin, `${command}${process.platform === "win32" ? ".cmd" : ""}`);
      writeFileSync(
        path,
        process.platform === "win32"
          ? `@echo substituted> ${JSON.stringify(marker)}\r\n`
          : `#!/bin/sh\nprintf substituted > ${JSON.stringify(marker)}\n`,
      );
      if (process.platform !== "win32") chmodSync(path, 0o755);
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

void test("installs authenticated producer trees in every native-building CI job", () => {
  const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  for (const [job, toolchain] of [
    ["check", "1.85.0-x86_64-unknown-linux-gnu"],
    ["cross-language-conformance", "1.85.0-x86_64-unknown-linux-gnu"],
    ["native-artifacts", "1.85.0-${{ matrix.target }}"],
    ["native-artifact-aggregate", "1.85.0-x86_64-unknown-linux-gnu"],
  ]) {
    const block = new RegExp(`\\n  ${job}:\\n([\\s\\S]*?)(?=\\n  [a-z][a-z-]+:\\n|$)`, "u").exec(
      workflow,
    )?.[1];
    assert.ok(block, job);
    assert.equal(block.includes(`toolchain: ${toolchain}`), true, job);
    assert.match(block, /components: rustfmt, clippy/u, job);
  }
  assert.match(
    workflow,
    /rustup target add "\$\{\{ matrix\.target \}\}" --toolchain "1\.85\.0-\$\{\{ matrix\.host \}\}"/u,
  );
  assert.doesNotMatch(workflow, /--force-non-host/u);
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
