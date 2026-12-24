import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { packageRoot as PACKAGE_ROOT } from "../support/paths.ts";

const CONFIG_PATH = join(PACKAGE_ROOT, "native-artifacts.json");
const PROVENANCE_SCHEMA_PATH = join(PACKAGE_ROOT, "native-provenance-schema.json");
const BUILD_SCRIPT = join(PACKAGE_ROOT, "scripts", "build-native.mjs");
const BUILD_ENVIRONMENT_SCRIPT = join(PACKAGE_ROOT, "scripts", "build-native-environment.mjs");
const NATIVE_PRODUCER_SCRIPT = join(PACKAGE_ROOT, "scripts", "native-producer.mjs");

interface NativeArtifactCell {
  readonly id: string;
  readonly os: string;
  readonly arch: string;
  readonly libc: string | null;
  readonly platformAbi: string;
  readonly abi: string;
  readonly target: string;
  readonly artifact: string;
  readonly attestation: string;
}

interface NativeArtifactConfig {
  readonly schemaVersion: string;
  readonly packageName: string;
  readonly crate: string;
  readonly runtimeAbi: string;
  readonly compatibilityArtifact: string;
  readonly install: Readonly<{
    readonly downloads: boolean;
    readonly fallback: boolean;
    readonly mode: string;
  }>;
  readonly noticeFiles: readonly string[];
  readonly cells: readonly NativeArtifactCell[];
}

interface NativeProvenanceSchema {
  readonly schemaVersion: string;
  readonly buildProvenanceSchemaVersion: string;
  readonly producerToolchains: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly build: Readonly<{
    readonly cargo: Readonly<{
      readonly offline: boolean;
      readonly source: string;
      readonly gnuTargetConfigurations: Readonly<Record<string, unknown>>;
      readonly targetConfigurations: Readonly<Record<string, unknown>>;
    }>;
    readonly cargoJobs: Readonly<{ readonly minimum: number; readonly maximum: number }>;
    readonly cargoArgs: readonly string[];
  }>;
  readonly paths: Readonly<{
    readonly nativeBuildInputRoots: readonly string[];
    readonly nativeBuildInputFileRoots: readonly string[];
    readonly nativeBuildInputDirectoryRoots: readonly string[];
    readonly requiredNativeBuildInputs: readonly string[];
  }>;
}

interface NativeBuildManifest {
  readonly built?: {
    readonly artifact?: {
      readonly path?: string;
      readonly sha256?: string;
      readonly bytes?: number;
    };
    readonly symbol?: { readonly symbol?: string };
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function isArtifactCell(value: unknown): value is NativeArtifactCell {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.os === "string" &&
    typeof value.arch === "string" &&
    (value.libc === null || typeof value.libc === "string") &&
    typeof value.platformAbi === "string" &&
    typeof value.abi === "string" &&
    typeof value.target === "string" &&
    typeof value.artifact === "string" &&
    typeof value.attestation === "string"
  );
}

function isNativeArtifactConfig(value: unknown): value is NativeArtifactConfig {
  if (!isRecord(value)) return false;
  const install = value.install;
  return (
    typeof value.schemaVersion === "string" &&
    typeof value.packageName === "string" &&
    typeof value.crate === "string" &&
    typeof value.runtimeAbi === "string" &&
    typeof value.compatibilityArtifact === "string" &&
    isRecord(install) &&
    typeof install.downloads === "boolean" &&
    typeof install.fallback === "boolean" &&
    typeof install.mode === "string" &&
    Array.isArray(value.noticeFiles) &&
    value.noticeFiles.every((file): file is string => typeof file === "string") &&
    Array.isArray(value.cells) &&
    value.cells.every(isArtifactCell)
  );
}

function isNativeBuildManifest(value: unknown): value is NativeBuildManifest {
  if (!isRecord(value)) return false;
  const built = value.built;
  if (built === undefined) return true;
  if (!isRecord(built)) return false;
  const artifact = built.artifact;
  const symbol = built.symbol;
  return (
    (artifact === undefined ||
      (isRecord(artifact) &&
        (artifact.path === undefined || typeof artifact.path === "string") &&
        (artifact.sha256 === undefined || typeof artifact.sha256 === "string") &&
        (artifact.bytes === undefined || typeof artifact.bytes === "number"))) &&
    (symbol === undefined ||
      (isRecord(symbol) && (symbol.symbol === undefined || typeof symbol.symbol === "string")))
  );
}

function isNativeProvenanceSchema(value: unknown): value is NativeProvenanceSchema {
  if (
    !isRecord(value) ||
    !isRecord(value.build) ||
    !isRecord(value.producerToolchains) ||
    !isRecord(value.paths)
  ) {
    return false;
  }
  const cargo = value.build.cargo;
  const cargoArgs = value.build.cargoArgs;
  const paths = value.paths;
  return (
    isRecord(cargo) &&
    typeof cargo.offline === "boolean" &&
    typeof cargo.source === "string" &&
    isRecord(cargo.gnuTargetConfigurations) &&
    isRecord(cargo.targetConfigurations) &&
    Array.isArray(cargoArgs) &&
    cargoArgs.every((argument): argument is string => typeof argument === "string") &&
    Array.isArray(paths.nativeBuildInputRoots) &&
    paths.nativeBuildInputRoots.every((path): path is string => typeof path === "string") &&
    Array.isArray(paths.nativeBuildInputFileRoots) &&
    paths.nativeBuildInputFileRoots.every((path): path is string => typeof path === "string") &&
    Array.isArray(paths.nativeBuildInputDirectoryRoots) &&
    paths.nativeBuildInputDirectoryRoots.every(
      (path): path is string => typeof path === "string",
    ) &&
    Array.isArray(paths.requiredNativeBuildInputs) &&
    paths.requiredNativeBuildInputs.every((path): path is string => typeof path === "string")
  );
}

function readConfig(): NativeArtifactConfig {
  const value: unknown = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as unknown;
  if (!isNativeArtifactConfig(value)) throw new Error("native artifact config is malformed");
  return value;
}

function readProvenanceSchema(): NativeProvenanceSchema {
  const value: unknown = JSON.parse(readFileSync(PROVENANCE_SCHEMA_PATH, "utf8")) as unknown;
  if (!isNativeProvenanceSchema(value)) throw new Error("native provenance schema is malformed");
  return value;
}

function readBuildManifest(path: string): NativeBuildManifest {
  const value: unknown = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (!isNativeBuildManifest(value)) throw new Error("native build metadata is malformed");
  return value;
}

function readProvenanceNotices(path: string): Readonly<Record<string, unknown>> | undefined {
  const value: unknown = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (!isRecord(value)) throw new Error("native provenance metadata is malformed");
  const notices = value.notices;
  return isRecord(notices) ? notices : undefined;
}

function builtArtifact(manifest: NativeBuildManifest): {
  readonly path: string;
  readonly sha256: string;
} {
  const artifact = manifest.built?.artifact;
  if (artifact?.path === undefined || artifact.sha256 === undefined) {
    throw new Error("native build metadata has no artifact digest");
  }
  return { path: artifact.path, sha256: artifact.sha256 };
}

describe("native artifact release matrix", () => {
  it("uses locked online crates.io resolution without repository vendoring", () => {
    const schema = readProvenanceSchema();
    expect(schema.schemaVersion).toBe("0.7");
    expect(schema.buildProvenanceSchemaVersion).toBe("0.6");
    expect(schema.build.cargo).toMatchObject({
      offline: false,
      source: "crates.io",
      gnuTargetConfigurations: {
        "aarch64-unknown-linux-gnu": {
          producer: {
            image:
              "quay.io/pypa/manylinux_2_28_aarch64@sha256:ad74e53b713f3b07d8c889c526dc0c6500da9827b45e38739570875fef52e28f",
            closureSha256: "b609ee872c5395e68840c987f87e640bd44316a49b6a502a1114b78123940f99",
            glibcBaseline: "2.28",
            driver: "usr/bin/gcc",
            readelf: "usr/bin/readelf",
          },
        },
        "x86_64-unknown-linux-gnu": {
          producer: {
            image:
              "quay.io/pypa/manylinux_2_28_x86_64@sha256:53390351aeb4688114b02c36a23b3e6ce1166ee9b7afc5df1a4f776354fc764c",
            closureSha256: "890d09395314a3f3a40a8d13d85493a6a1a92da7b7d97bff3d545a027998cd9a",
            glibcBaseline: "2.28",
            driver: "usr/bin/gcc",
            readelf: "usr/bin/readelf",
          },
        },
      },
      targetConfigurations: {
        "aarch64-unknown-linux-musl": {
          rustflags: ["-C", "target-feature=-crt-static"],
          producer: {
            image:
              "ghcr.io/rust-cross/rust-musl-cross@sha256:df3a237bd30b35c63398598d15165bf7ff7a32c263fac6227f727256a274fabb",
            closureSha256: "3ea3c580a132e375f45aa6cbc1663e6df917a1a69cfbc456b8b3f8aacf9b187b",
            driver: "bin/aarch64-unknown-linux-musl-gcc",
          },
          dynamicDependencies: ["libgcc_s.so.1", "libc.so"],
        },
        "x86_64-unknown-linux-musl": {
          rustflags: ["-C", "target-feature=-crt-static"],
          producer: {
            image:
              "ghcr.io/rust-cross/rust-musl-cross@sha256:fb7229c2a7dd84957e3a46f8bec7d01c4ec7c295ad159606623093a0a9286253",
            closureSha256: "9c3fcac483d814152aca1db0e0ece70803a5b106888af81e24c8ec2ce86947a2",
            driver: "bin/x86_64-unknown-linux-musl-gcc",
          },
          dynamicDependencies: ["libgcc_s.so.1", "libc.so"],
        },
      },
    });
    expect(schema.build.cargoArgs).toEqual([
      "build",
      "--locked",
      "--package",
      "sytui-napi",
      "--target",
    ]);
    expect(schema.build.cargoJobs).toEqual({ minimum: 1, maximum: 4 });
    expect(Object.keys(schema.producerToolchains)).toEqual(
      readConfig().cells.map(({ target }) => target),
    );
    expect(schema.paths.nativeBuildInputRoots).not.toContain("vendor");
    expect(schema.paths.nativeBuildInputDirectoryRoots).not.toContain("vendor");
    expect(schema.paths.nativeBuildInputFileRoots).not.toContain(".cargo/config");
    expect(schema.paths.nativeBuildInputFileRoots).not.toContain(".cargo/config.toml");
    expect(schema.paths.requiredNativeBuildInputs).toEqual([
      "Cargo.toml",
      "Cargo.lock",
      "rust-toolchain.toml",
      "release-toolchain.json",
      "scripts/release/release-toolchain.mjs",
      "scripts/build/windows-producer.mjs",
      "packages/sytui/scripts/gnu-producer-linker.sh",
      "packages/sytui/scripts/native-producer.mjs",
    ]);
    const buildContract = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `import { buildEnvironment } from ${JSON.stringify(pathToFileURL(BUILD_ENVIRONMENT_SCRIPT).href)};
import { nativeCargoBuildArguments } from ${JSON.stringify(pathToFileURL(NATIVE_PRODUCER_SCRIPT).href)};
const environment = buildEnvironment(
  "/tmp/sytui-native-target",
  { target: "test-target", os: "linux" },
  {
    target: "test-target",
    binDirectory: "/tmp/sytui-toolchain/bin",
    toolchainDirectory: "/tmp/sytui-toolchain",
    rustc: "/tmp/sytui-toolchain/bin/rustc",
  },
  null,
  { HOME: "/tmp/sytui-home" },
  "/tmp/sytui-repository",
);
process.stdout.write(JSON.stringify({
  args: nativeCargoBuildArguments("aarch64-apple-darwin", null),
  cargoNetOffline: environment.CARGO_NET_OFFLINE,
}));`,
      ],
      { cwd: PACKAGE_ROOT, encoding: "utf8" },
    );
    expect(buildContract.status).toBe(0);
    expect(JSON.parse(buildContract.stdout) as unknown).toEqual({
      args: ["build", "--locked", "--package", "sytui-napi", "--target", "aarch64-apple-darwin"],
      cargoNetOffline: "false",
    });
    const buildScript =
      readFileSync(BUILD_SCRIPT, "utf8") + readFileSync(BUILD_ENVIRONMENT_SCRIPT, "utf8");
    // lint-tests-allow source-spelling-assertion: release boundary forbids Cargo offline switches before Cargo is spawned.
    expect(buildScript).not.toContain("--offline");
    // lint-tests-allow source-spelling-assertion: release boundary forbids source replacement switches before Cargo is spawned.
    expect(buildScript).not.toContain("vendored-sources");
  });

  it("declares every supported ABI cell without an install-time fallback", () => {
    const config = readConfig();
    expect(config).toMatchObject({
      schemaVersion: "0.2",
      packageName: "@synthryn/sytui",
      crate: "sytui-napi",
      runtimeAbi: "node-api-4",
      compatibilityArtifact: "dist/native/sytui-napi.node",
      install: { downloads: false, fallback: false, mode: "packaged-artifact" },
      noticeFiles: ["LICENSE", "THIRD-PARTY-NOTICES"],
    });
    expect(config.cells.map(({ id }) => id)).toEqual([
      "darwin-arm64",
      "darwin-x64",
      "linux-arm64-gnu",
      "linux-x64-gnu",
      "linux-arm64-musl",
      "linux-x64-musl",
      "win32-arm64",
      "win32-x64",
    ]);
    expect(new Set(config.cells.map(({ target }) => target)).size).toBe(config.cells.length);
    for (const cell of config.cells) {
      expect(cell.artifact).toMatch(/^dist\/native\/sytui-napi(?:-[a-z0-9-]+)?\.node$/u);
      expect(cell.attestation).toBe(`${cell.artifact}.provenance.json`);
      expect(cell.target.length).toBeGreaterThan(0);
      expect(cell.platformAbi.length).toBeGreaterThan(0);
      expect(cell.abi).toBe("node-api-4");
      expect(cell.os).toMatch(/^(darwin|linux|win32)$/u);
      expect(cell.arch).toMatch(/^(arm64|x64)$/u);
    }
    expect(config.cells.filter(({ os }) => os === "linux").map(({ libc }) => libc)).toEqual([
      "gnu",
      "gnu",
      "musl",
      "musl",
    ]);
    expect(config.cells.filter(({ os }) => os !== "linux").every(({ libc }) => libc === null)).toBe(
      true,
    );
  });

  // Package-manager bin shims export NODE_PATH, which the producer refuses before any other check.
  const { NODE_PATH: _shimNodePath, ...producerEnvironment } = process.env;

  it("rejects an undeclared platform before invoking cargo", () => {
    const result = spawnSync(process.execPath, [BUILD_SCRIPT], {
      cwd: PACKAGE_ROOT,
      env: { ...producerEnvironment, SYTUI_NATIVE_CELL: "freebsd-x64" },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain("SYTUI_NATIVE_CELL_UNSUPPORTED");
  });

  it.each(["0", "5", "1.5", "01", "not-a-number"])(
    "rejects Cargo job count %s before invoking cargo",
    (jobs) => {
      const result = spawnSync(process.execPath, [BUILD_SCRIPT, "--cargo-jobs", jobs], {
        cwd: PACKAGE_ROOT,
        env: producerEnvironment,
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(`${result.stdout}\n${result.stderr}`).toContain(
        "SYTUI_NATIVE_BUILD_INPUT_INVALID: --cargo-jobs must be an integer from 1 through 4",
      );
    },
  );

  it("lets SYTUI_NATIVE_CARGO_JOBS replace the script count, within the same bounds", () => {
    const result = spawnSync(process.execPath, [BUILD_SCRIPT, "--cargo-jobs", "1"], {
      cwd: PACKAGE_ROOT,
      env: { ...producerEnvironment, SYTUI_NATIVE_CARGO_JOBS: "5" },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      "SYTUI_NATIVE_BUILD_INPUT_INVALID: SYTUI_NATIVE_CARGO_JOBS must be an integer from 1 through 4",
    );
  });

  it("keeps the reproducibility flag compatible with Cargo job validation", () => {
    const result = spawnSync(
      process.execPath,
      [BUILD_SCRIPT, "--verify-reproducible", "--cargo-jobs", "5"],
      { cwd: PACKAGE_ROOT, env: producerEnvironment, encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      "SYTUI_NATIVE_BUILD_INPUT_INVALID: --cargo-jobs must be an integer from 1 through 4",
    );
  });

  it("removes ambient Cargo terminal display configuration from the Cargo environment", () => {
    const terminalEnvironment = {
      CARGO_TERM_QUIET: "true",
      CARGO_TERM_VERBOSE: "true",
      CARGO_TERM_COLOR: "always",
      CARGO_TERM_HYPERLINKS: "true",
      CARGO_TERM_UNICODE: "true",
      CARGO_TERM_PROGRESS_WHEN: "never",
      CARGO_TERM_PROGRESS_WIDTH: "80",
      CARGO_TERM_PROGRESS_TERM_INTEGRATION: "true",
    };
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `import { buildEnvironment } from ${JSON.stringify(pathToFileURL(BUILD_ENVIRONMENT_SCRIPT).href)};
const terminalEnvironment = ${JSON.stringify(terminalEnvironment)};
const environment = buildEnvironment(
  "/tmp/sytui-native-target",
  { target: "test-target", os: "linux" },
  {
    target: "test-target",
    binDirectory: "/tmp/sytui-toolchain/bin",
    toolchainDirectory: "/tmp/sytui-toolchain",
    rustc: "/tmp/sytui-toolchain/bin/rustc",
  },
  null,
  { HOME: "/tmp/sytui-home", ...terminalEnvironment },
  "/tmp/sytui-repository",
);
process.stdout.write(JSON.stringify(
  Object.keys(environment).filter((name) => name.startsWith("CARGO_TERM_")),
));`,
      ],
      { cwd: PACKAGE_ROOT, encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout) as unknown).toEqual([]);
  });

  it("rejects undocumented Cargo terminal environment variables", () => {
    const result = spawnSync(process.execPath, [BUILD_SCRIPT], {
      cwd: PACKAGE_ROOT,
      env: { CARGO_TERM_FOO: "true" },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      "SYTUI_NATIVE_BUILD_INPUT_INVALID: CARGO_TERM_FOO is not allowed for a reproducible native build; use the declared build configuration instead",
    );
  });

  it("rejects ambient Cargo job configuration", () => {
    const result = spawnSync(process.execPath, [BUILD_SCRIPT], {
      cwd: PACKAGE_ROOT,
      env: { CARGO_BUILD_JOBS: "1" },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      "CARGO_BUILD_JOBS is not allowed for a reproducible native build",
    );
  });

  it.skipIf(!existsSync(join(PACKAGE_ROOT, "dist", "native", "manifest.json")))(
    "records checksums and notice hooks for a built artifact",
    () => {
      const manifestPath = join(PACKAGE_ROOT, "dist", "native", "manifest.json");
      const manifest = readBuildManifest(manifestPath);
      expect(manifest.built?.artifact?.sha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(manifest.built?.artifact?.bytes).toBeGreaterThan(0);
      expect(manifest.built?.symbol?.symbol).toBe("napi_register_module_v1");
      const artifact = builtArtifact(manifest);
      const artifactPath = artifact.path;
      expect(artifactPath).toMatch(/^dist\/native\/sytui-napi(?:-[a-z0-9-]+)?\.node$/u);
      const checksum = readFileSync(`${join(PACKAGE_ROOT, artifactPath)}.sha256`, "utf8");
      expect(checksum).toContain(artifact.sha256);
      const notices = readProvenanceNotices(
        join(PACKAGE_ROOT, "dist", "native", "provenance.json"),
      );
      expect(notices?.required).toBe(true);
      expect(notices?.files).toHaveLength(2);
    },
  );
});
