import * as fs from "node:fs";

import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterAll, describe, expect, it, vi } from "vitest";
import {
  createNativeSession,
  NATIVE_BUILD_CONFIGURATION,
  resolveNativeArtifactPath,
} from "../../src/host/index.ts";

import {
  readNativeArtifactManifest,
  type NativeArtifactCell,
} from "../../src/host/native-artifact.ts";
import { assertGlibcRuntimeSupported } from "../../src/host/native-glibc.ts";
import { packageRoot as PACKAGE_ROOT } from "../support/paths.ts";
import { selectAttestedProvenanceCell } from "../../src/host/native-loader.ts";
import {
  assertNativeAttestationShape,
  assertNativeBuildProvenanceIdentity,
  NATIVE_PROVENANCE_SCHEMA,
} from "../../src/host/native-provenance.ts";
import {
  testArtifactFailure,
  disposeNativeManifestFixture,
  getNativeManifestFixture,
  importFixtureLoader,
  declaredNativeArtifactCell,
  declaredNativeArtifactCellForArtifact,
  currentNativeArtifactCell,
  nativeOptionsForCell,
  tamperProvenanceAfterFirstRead,
  provenanceDigest,
  validAttestationFixture,
  validProvenanceCellFixture,
  alternateProvenanceCellFixture,
  cloneRecord,
  parseRecord,
  fixtureString,
  nestedRecord,
  firstRecord,
  lastRecord,
  setFirstRecordPath,
  waitForReadyInputEvents,
} from "./native-support.ts";
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, readFileSync: vi.fn<typeof fs.readFileSync>(actual.readFileSync) };
});

describe("host native loader", () => {
  afterAll(disposeNativeManifestFixture);
  it("binds identity to the provenance snapshot verified before loading", async () => {
    const fixtureLoader = await importFixtureLoader();
    const provenancePath = join(
      fs.realpathSync(getNativeManifestFixture().root),
      NATIVE_PROVENANCE_SCHEMA.paths.buildRecords.provenance,
    );
    const original = fs.readFileSync(provenancePath, "utf8");
    const tamper = tamperProvenanceAfterFirstRead(provenancePath, original);
    try {
      expect(() => fixtureLoader.loadNativeBinding()).not.toThrow();
      expect(tamper.reads()).toBe(1);
    } finally {
      tamper.restore();
    }
  });

  it("rejects pack-side provenance shape mutations before loading", async () => {
    const fixtureLoader = await importFixtureLoader();
    const artifactPath = fixtureLoader.resolveNativeArtifactPath();
    const attestationPath = `${artifactPath}.provenance.json`;
    const original = fs.readFileSync(attestationPath, "utf8");
    const valid = parseRecord(original);
    const mutations: Array<(value: Record<string, unknown>) => void> = [
      (value) => {
        setFirstRecordPath(value, "nativeBuildInputs", "untrusted.bin");
      },
      (value) => {
        setFirstRecordPath(value, "noticeFiles", "LICENSE");
      },
      (value) => {
        nestedRecord(value, "source").config = provenanceDigest("other.json");
      },
      (value) => {
        nestedRecord(value, "buildRecords").manifest = {
          ...provenanceDigest(NATIVE_PROVENANCE_SCHEMA.paths.buildRecords.manifest),
          sha256: "b".repeat(64),
        };
      },
    ];
    try {
      for (const mutate of mutations) {
        const mutated = cloneRecord(valid);
        mutate(mutated);
        fs.writeFileSync(attestationPath, JSON.stringify(mutated));
        expect(() => fixtureLoader.loadNativeBinding()).toThrowError(/attestation/u);
      }
    } finally {
      fs.writeFileSync(attestationPath, original);
    }
  });

  it("fails closed when the generated checksum manifest is missing", () => {
    const directory = fs.mkdtempSync(join(tmpdir(), "sytui-native-loader-"));
    const configPath = join(directory, "native-artifacts.json");
    const packageManifestPath = join(directory, "package.json");
    try {
      fs.writeFileSync(
        configPath,
        JSON.stringify({
          schemaVersion: "0.2",
          requiredReleaseCells: ["darwin-arm64"],
          packageName: "@synthryn/sytui",
          crate: "sytui-napi",
          runtimeAbi: "node-api-4",
          artifactExtension: ".node",
          compatibilityArtifact: "dist/native/sytui-napi.node",
          install: { downloads: false, fallback: false, mode: "packaged-artifact" },
          cells: [
            {
              id: "darwin-arm64",
              os: "darwin",
              arch: "arm64",
              libc: null,
              platformAbi: "darwin",
              abi: "node-api-4",
              target: "aarch64-apple-darwin",
              artifact: "dist/native/sytui-napi.node",
              attestation: "dist/native/sytui-napi.node.provenance.json",
            },
          ],
        }),
      );
      fs.writeFileSync(
        packageManifestPath,
        JSON.stringify({
          name: "@synthryn/sytui",
          engines: { node: ">=22.22.1 <23 || >=24.15.0 <25 || >=26.0.0 <27", bun: ">=1.3 <2" },
        }),
      );
      expect(() =>
        readNativeArtifactManifest(
          configPath,
          packageManifestPath,
          directory,
          NATIVE_BUILD_CONFIGURATION,
          testArtifactFailure,
        ),
      ).toThrowError(/generated native artifact manifest/u);
    } finally {
      fs.rmSync(directory, { force: true, recursive: true });
    }
  });

  it("selects one declared artifact for each supported runtime cell", () => {
    const currentCell = currentNativeArtifactCell();
    const currentOptions = nativeOptionsForCell(currentCell);
    expect(resolveNativeArtifactPath(undefined, currentOptions)).toBe(
      join(PACKAGE_ROOT, currentCell.artifact),
    );

    const compatibilityCell = declaredNativeArtifactCellForArtifact(
      NATIVE_BUILD_CONFIGURATION.artifact,
    );
    const compatibilityOptions = nativeOptionsForCell(compatibilityCell);
    expect(resolveNativeArtifactPath(undefined, compatibilityOptions)).toBe(
      join(PACKAGE_ROOT, "dist/native/sytui-napi.node"),
    );

    const linuxMuslCell = declaredNativeArtifactCell("linux-x64-musl");
    const linuxMuslOptions = nativeOptionsForCell(linuxMuslCell, "bun", "1.3.14");
    expect(resolveNativeArtifactPath(linuxMuslCell.artifact, linuxMuslOptions)).toBe(
      join(PACKAGE_ROOT, "dist/native/sytui-napi-linux-x64-musl.node"),
    );
  });

  it("selects exactly one aggregate provenance record for every native cell", () => {
    const first = {
      cell: "darwin-arm64",
      target: "aarch64-apple-darwin",
      artifact: { path: "dist/native/sytui-napi.node", sha256: "a".repeat(64), bytes: 1 },
    };
    const second = {
      cell: "linux-x64-gnu",
      target: "x86_64-unknown-linux-gnu",
      artifact: {
        path: "dist/native/sytui-napi-linux-x64-gnu.node",
        sha256: "b".repeat(64),
        bytes: 2,
      },
    };
    const aggregate = {
      aggregate: true,
      cell: first.cell,
      target: first.target,
      cells: [first, second],
    };
    expect(selectAttestedProvenanceCell(aggregate, second.cell)).toEqual(second);
    expect(selectAttestedProvenanceCell(aggregate, "linux-arm64-gnu")).toBeNull();
    expect(
      selectAttestedProvenanceCell({ ...aggregate, cells: [first, second, second] }, second.cell),
    ).toBeNull();
  });

  it("rejects an internally consistent pre-retained-projection native spec cohort", () => {
    const old = validAttestationFixture();
    old.spec = {
      contractId: "sytui.native.slice",
      contractRevision: "0.9",
      specRevision: "0.12",
      nativeManifestDigest: "93c2d670ba27bbc9c4c204829c5b0519cc81fc86a6ec4f3a19b57268bbefcd48",
      specManifestDigest: "180d3d02870cfebcb4144eb1a42aa0df2ad52f53be1475f6f6c847ba4382cbe9",
    };
    expect(() => assertNativeAttestationShape(old, "fixture", testArtifactFailure)).toThrowError(
      /incompatible with the compiled host/u,
    );
  });

  it("rejects pack-side provenance mutations with the same structural envelope", () => {
    const valid = validAttestationFixture();
    expect(() => assertNativeAttestationShape(valid, "fixture", testArtifactFailure)).not.toThrow();

    const mutations: Array<(value: Record<string, unknown>) => void> = [
      (value) => {
        setFirstRecordPath(value, "nativeBuildInputs", "untrusted.bin");
      },
      (value) => {
        setFirstRecordPath(value, "noticeFiles", "LICENSE");
      },
      (value) => {
        nestedRecord(value, "source").config = provenanceDigest("other.json");
      },
      (value) => {
        nestedRecord(value, "buildRecords").manifest = {
          ...provenanceDigest("dist/native/manifest.json"),
          sha256: "b".repeat(64),
        };
      },
    ];
    for (const mutate of mutations) {
      const mutated = cloneRecord(valid);
      mutate(mutated);
      expect(() =>
        assertNativeAttestationShape(mutated, "fixture", testArtifactFailure),
      ).toThrowError(/native artifact attestation/u);
    }
  });

  it("records only bounded Cargo job overrides in build provenance", () => {
    const valid = validAttestationFixture();
    const build = nestedRecord(valid, "build");
    const target = fixtureString(build, "target");
    const baseCargoArgs = [...NATIVE_PROVENANCE_SCHEMA.build.cargoArgs, target];
    build.cargoArgs = [...baseCargoArgs, "--jobs", "1"];
    expect(() => assertNativeAttestationShape(valid, "fixture", testArtifactFailure)).not.toThrow();

    for (const jobs of ["0", "5", "01", "1.5", "9007199254740992"]) {
      const mutated = cloneRecord(valid);
      nestedRecord(mutated, "build").cargoArgs = [...baseCargoArgs, "--jobs", jobs];
      expect(() =>
        assertNativeAttestationShape(mutated, "fixture", testArtifactFailure),
      ).toThrowError(/attestation build inputs/u);
    }

    const priorAttestation = cloneRecord(valid);
    priorAttestation.schemaVersion = "0.6";
    expect(() =>
      assertNativeAttestationShape(priorAttestation, "fixture", testArtifactFailure),
    ).toThrowError(/attestation identity is invalid/u);

    const priorProvenance = validProvenanceCellFixture();
    priorProvenance.schemaVersion = "0.5";
    expect(() =>
      assertNativeBuildProvenanceIdentity(priorProvenance, "fixture", testArtifactFailure),
    ).toThrowError(/provenance identity is invalid/u);
  });

  it("rejects consistent substituted producer identities", () => {
    const attestation = validAttestationFixture();
    const provenance = validProvenanceCellFixture();
    nestedRecord(nestedRecord(attestation, "build"), "toolchain").cargoSha256 = "d".repeat(64);
    nestedRecord(nestedRecord(provenance, "build"), "toolchain").cargoSha256 = "d".repeat(64);
    expect(() =>
      assertNativeAttestationShape(attestation, "fixture", testArtifactFailure),
    ).toThrowError(/attestation build inputs/u);
    expect(() =>
      assertNativeBuildProvenanceIdentity(provenance, "fixture", testArtifactFailure),
    ).toThrowError(/provenance identity is invalid/u);
  });

  it("rejects aggregate provenance metadata mutations", () => {
    const aggregateCell = validProvenanceCellFixture();
    const alternateCell = alternateProvenanceCellFixture(aggregateCell);
    const expectedCells: NativeArtifactCell[] = [
      {
        id: "darwin-arm64",
        os: "darwin",
        arch: "arm64",
        libc: null,
        platformAbi: "darwin",
        abi: NATIVE_PROVENANCE_SCHEMA.runtimeAbi,
        target: "aarch64-apple-darwin",
        artifact: NATIVE_BUILD_CONFIGURATION.artifact,
        attestation: `${NATIVE_BUILD_CONFIGURATION.artifact}.provenance.json`,
      },
      {
        id: "linux-x64-gnu",
        os: "linux",
        arch: "x64",
        libc: "gnu",
        libcFamily: "glibc",
        platformAbi: "gnu",
        abi: NATIVE_PROVENANCE_SCHEMA.runtimeAbi,
        target: "x86_64-unknown-linux-gnu",
        artifact: "dist/native/sytui-napi-linux-x64-gnu.node",
        attestation: "dist/native/sytui-napi-linux-x64-gnu.node.provenance.json",
      },
    ];
    const aggregate = {
      schemaVersion: NATIVE_PROVENANCE_SCHEMA.buildProvenanceSchemaVersion,
      packageName: NATIVE_PROVENANCE_SCHEMA.packageName,
      crate: NATIVE_PROVENANCE_SCHEMA.crate,
      runtimeAbi: NATIVE_PROVENANCE_SCHEMA.runtimeAbi,
      aggregate: true,
      cell: fixtureString(aggregateCell, "cell"),
      target: fixtureString(aggregateCell, "target"),
      profile: fixtureString(aggregateCell, "profile"),
      source: cloneRecord(nestedRecord(aggregateCell, "source")),
      toolchain: cloneRecord(nestedRecord(aggregateCell, "toolchain")),
      reproducibility: cloneRecord(nestedRecord(aggregateCell, "reproducibility")),
      notices: cloneRecord(nestedRecord(aggregateCell, "notices")),
      glibc: null,
      artifact: cloneRecord(nestedRecord(aggregateCell, "artifact")),
      cells: [aggregateCell, alternateCell],
      symbol: cloneRecord(nestedRecord(aggregateCell, "symbol")),
      load: cloneRecord(nestedRecord(aggregateCell, "load")),
      install: cloneRecord(nestedRecord(aggregateCell, "install")),
    };
    const assertIdentity = (value: Record<string, unknown>): void => {
      assertNativeBuildProvenanceIdentity(
        value,
        "fixture",
        (message, path) => testArtifactFailure("SYTUI_NATIVE_ARTIFACT_INVALID", message, path),
        expectedCells,
      );
    };
    expect(() => assertIdentity(aggregate)).not.toThrow();

    const mutations: Array<(value: Record<string, unknown>) => void> = [
      (value) => {
        nestedRecord(value, "source").config = provenanceDigest("other.json");
      },
      (value) => {
        nestedRecord(value, "reproducibility").sourceDateEpoch = "1";
      },
      (value) => {
        const notices = nestedRecord(value, "notices");
        lastRecord(notices, "files").sha256 = "b".repeat(64);
      },
      (value) => {
        nestedRecord(firstRecord(value, "cells"), "source").config = provenanceDigest("other.json");
      },
    ];
    for (const mutate of mutations) {
      const mutated = cloneRecord(aggregate);
      mutate(mutated);
      expect(() => assertIdentity(mutated)).toThrowError(/provenance identity is invalid/u);
    }

    const localMutations: Array<(value: Record<string, unknown>) => void> = [
      (value) => {
        nestedRecord(firstRecord(value, "cells"), "toolchain").rustc = "";
      },
      (value) => {
        nestedRecord(lastRecord(value, "cells"), "reproducibility").rebuild = {
          checked: true,
          sha256: "not-a-digest",
        };
      },
      (value) => {
        nestedRecord(lastRecord(value, "cells"), "symbol").tool = "";
      },
      (value) => {
        nestedRecord(lastRecord(value, "cells"), "load").reason = "";
      },
    ];
    for (const mutate of localMutations) {
      const mutated = cloneRecord(aggregate);
      mutate(mutated);
      expect(() => assertIdentity(mutated)).toThrowError(/provenance identity is invalid/u);
    }

    const misbound = cloneRecord(aggregate);
    const misboundCell = lastRecord(misbound, "cells");
    misboundCell.target = "aarch64-unknown-linux-musl";
    const misboundBuild = nestedRecord(misboundCell, "build");
    misboundBuild.target = "aarch64-unknown-linux-musl";
    misboundBuild.cargoArgs = [
      ...NATIVE_PROVENANCE_SCHEMA.build.cargoArgs,
      "aarch64-unknown-linux-musl",
    ];
    expect(() => assertIdentity(misbound)).toThrowError(/provenance identity is invalid/u);

    const rogue = cloneRecord(aggregate);
    lastRecord(rogue, "cells").cell = "linux-x64-rogue";
    expect(() => assertIdentity(rogue)).toThrowError(/provenance identity is invalid/u);
  });

  it("rejects hostile platform cells and runtime API versions before loading", () => {
    expect(() =>
      resolveNativeArtifactPath(undefined, {
        platform: "solaris",
        arch: "x64",
        runtime: "node",
        runtimeVersion: "22.23.2",
      }),
    ).toThrowError(/SYTUI_NATIVE_PLATFORM_UNSUPPORTED/u);
    expect(() =>
      resolveNativeArtifactPath(undefined, {
        platform: "darwin",
        arch: "arm64",
        runtime: "node",
        runtimeVersion: "21.0.0",
      }),
    ).toThrowError(/SYTUI_NATIVE_API_UNSUPPORTED/u);
    for (const runtimeVersion of ["23.0.0", "24.14.1", "25.0.0", "27.0.0"]) {
      expect(() =>
        resolveNativeArtifactPath(undefined, { runtime: "node", runtimeVersion }),
      ).toThrowError(/SYTUI_NATIVE_API_UNSUPPORTED/u);
    }
    expect(() =>
      resolveNativeArtifactPath(undefined, {
        platform: "linux",
        arch: "s390x",
        libc: "gnu",
        runtime: "node",
        runtimeVersion: "22.23.2",
      }),
    ).toThrowError(/SYTUI_NATIVE_PLATFORM_UNSUPPORTED/u);
  });

  it("rejects an older glibc host before native loading", () => {
    const provenance = {
      aggregate: true,
      cells: [
        {
          cell: "linux-x64-gnu",
          glibc: { family: "glibc", baseline: "2.28", maximumRequired: "2.17" },
        },
      ],
    };
    const cell = { id: "linux-x64-gnu", libc: "gnu" };
    expect(() =>
      assertGlibcRuntimeSupported(cell, provenance, "artifact.node", testArtifactFailure, "2.27"),
    ).toThrowError(
      /SYTUI_NATIVE_PLATFORM_UNSUPPORTED: host GLIBC_2\.27 is older than the supported GLIBC_2\.28 baseline; use a host with glibc 2\.28 or newer/u,
    );
    expect(() =>
      assertGlibcRuntimeSupported(cell, provenance, "artifact.node", testArtifactFailure, "2.28"),
    ).not.toThrow();
  });

  it("exposes bounded input, resize, output, close, and diagnostics through the facade", async () => {
    const session = createNativeSession();

    expect(session.diagnostics()).toEqual({
      disposed: false,
      pendingEvents: 0,
      pendingInputEvents: 0,
      pendingOutputBytes: 0,
      wakeCount: 0,
      lastFrameRevision: null,
      frameWarnings: [],
    });
    expect(session.resize(40, 8)).toMatchObject({ columns: 40, rows: 8, woke: true });
    expect(session.feedInput(new Uint8Array([0x1b, 0x5b, 0x41]))).toBe(1);
    expect(session.pendingInputEvents()).toBe(2);
    await waitForReadyInputEvents(session, 2);
    expect(session.drainInputEvents(2).byteLength).toBeGreaterThan(0);
    expect(session.pendingInputEvents()).toBe(0);

    session.close();
    expect(session.isDisposed()).toBe(true);
    expect(session.diagnostics()).toMatchObject({ disposed: true });
    expect(() => session.close()).not.toThrow();
    expect(() => session.pendingInputEvents()).toThrowError(/SYTUI_NAPI_INVALID_STATE/u);
  });
});
