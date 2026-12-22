import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function compareOrdinal(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function fixtureDigestBytes(path, bytes) {
  return {
    path,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
  };
}

export function fixtureFileRecord(fixture, path) {
  return fixtureDigestBytes(path, readFileSync(join(fixture, path)));
}

export function writeFixtureSourceFile(directory, path, bytes) {
  const target = join(directory, path);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, bytes);
}

export function fixtureSourceManifest(config, cell, artifact, symbol, load, reproducibility) {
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
