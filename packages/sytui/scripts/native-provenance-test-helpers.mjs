import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { realpathSync, readFileSync, writeFileSync } from "node:fs";

import { assertNativeArtifactAttestation } from "./native-provenance.mjs";

export function withFixtureWorkspace(fixture, callback) {
  if (process.env.ACT !== "true") return callback();
  const inheritedWorkspace = process.env.GITHUB_WORKSPACE;
  process.env.GITHUB_WORKSPACE = realpathSync(fixture);
  try {
    return callback();
  } finally {
    if (inheritedWorkspace === undefined) delete process.env.GITHUB_WORKSPACE;
    else process.env.GITHUB_WORKSPACE = inheritedWorkspace;
  }
}

export function fixtureWindowsLinker(provenanceSchema, target) {
  const windowsTarget = provenanceSchema.build.windowsMsvc.targets[target];
  if (windowsTarget === undefined) {
    const darwinConfiguration = provenanceSchema.build.darwinApple;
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
      return {
        kind: "apple-clang",
        targetArch: darwinTargetArch,
        xcode: { kind: "xcode", version: "16.4", build: "16F6" },
        sdk: { name: darwinConfiguration.sdk, version: "15.5", build: "24F74" },
        signatures: darwinConfiguration.signatureFiles.map((path) => ({
          path,
          identifier: "com.apple.fixture",
          teamIdentifier: "not set",
          cdhash: "b".repeat(40),
          authority: "Software Signing",
        })),
        files,
        sha256: hash.digest("hex"),
      };
    }
    return (
      provenanceSchema.build.cargo.gnuTargetConfigurations[target] ??
      provenanceSchema.build.cargo.targetConfigurations[target] ??
      null
    );
  }
  const files = [
    ...provenanceSchema.build.windowsMsvc.driverFiles.map((name) => `bin/${name}`),
    ...provenanceSchema.build.windowsMsvc.msvcLibraries.map((name) => `lib/msvc/${name}`),
    ...provenanceSchema.build.windowsMsvc.sdkUmLibraries.map((name) => `lib/um/${name}`),
    ...provenanceSchema.build.windowsMsvc.sdkUcrtLibraries.map((name) => `lib/ucrt/${name}`),
  ]
    .toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .map((path) => ({ path, sha256: "a".repeat(64), bytes: 1 }));
  const hash = createHash("sha256");
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\0${String(file.bytes)}\0`);
  const signatures = provenanceSchema.build.windowsMsvc.driverFiles
    .map((name) => ({
      path: `bin/${name}`,
      subject: "CN=Microsoft Corporation, O=Microsoft Corporation, C=US",
      signerSha256: "b".repeat(64),
      rootSha256: provenanceSchema.build.windowsMsvc.codeSigning.rootSha256[0],
    }))
    .toSorted(({ path: left }, { path: right }) => (left < right ? -1 : left > right ? 1 : 0));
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

export function fixtureGlibc(provenanceSchema, target) {
  const configuration = provenanceSchema.build.cargo.gnuTargetConfigurations[target];
  return configuration === undefined
    ? null
    : {
        family: "glibc",
        baseline: configuration.producer.glibcBaseline,
        maximumRequired: configuration.producer.glibcBaseline,
      };
}

export function assertBoundProvenanceMutations({
  provenancePath,
  metadataPath,
  options,
  validMetadata,
  validProvenance,
}) {
  const writeBoundProvenance = (provenance) => {
    writeFileSync(provenancePath, JSON.stringify(provenance));
    const bytes = readFileSync(provenancePath);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const metadata = JSON.parse(validMetadata);
    metadata.nativeBuildProvenanceSha256 = digest;
    metadata.buildRecords.provenance.sha256 = digest;
    metadata.buildRecords.provenance.bytes = bytes.byteLength;
    writeFileSync(metadataPath, JSON.stringify(metadata));
  };
  const provenanceMutations = [
    {
      mutate: (value) => {
        value.source.config.sha256 = "d".repeat(64);
      },
      error: /source binding is stale/u,
    },
    {
      mutate: (value) => {
        value.reproducibility.sourceDateEpoch = "1";
      },
      error: /reproducibility is stale/u,
    },
    {
      mutate: (value) => {
        value.notices.files.at(-1).sha256 = "e".repeat(64);
      },
      error: /notice binding is stale/u,
    },
    {
      mutate: (value) => {
        value.notices.files[0].sha256 = "f".repeat(64);
      },
      error: /notice binding is stale/u,
    },
  ];
  for (const { mutate, error } of provenanceMutations) {
    const mutated = JSON.parse(validProvenance);
    mutate(mutated);
    writeBoundProvenance(mutated);
    assert.throws(() => assertNativeArtifactAttestation(options), error);
  }
}
