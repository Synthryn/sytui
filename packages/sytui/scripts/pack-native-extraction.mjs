import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  assertNativeAggregateRecords,
  assertNativeArtifactAttestation,
  assertNativeDependencyInventory,
} from "./native-provenance.mjs";

const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");
const MAX_TAR_DIAGNOSTIC_BYTES = 64 * 1024;

export function extractPackedFile(tarball, archivePath, destinationPath, environment) {
  const output = openSync(destinationPath, "w");
  let result;
  try {
    result = spawnSync(TAR_COMMAND, ["-xOf", tarball, archivePath], {
      cwd: REPOSITORY_ROOT,
      env: environment,
      encoding: "utf8",
      maxBuffer: MAX_TAR_DIAGNOSTIC_BYTES,
      stdio: ["ignore", output, "pipe"],
      timeout: 120_000,
      windowsHide: true,
    });
  } finally {
    closeSync(output);
  }
  if (result.error !== undefined) {
    throw new Error(`reading packed ${archivePath} failed: ${result.error.message}`, {
      cause: result.error,
    });
  }
  if (result.status !== 0) {
    const diagnostics = [result.stdout, result.stderr]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join("\n");
    throw new Error(
      `reading packed ${archivePath} failed with code ${String(result.status)}${diagnostics ? `\n${diagnostics}` : ""}`,
    );
  }
  if (!statSync(destinationPath).isFile()) {
    throw new Error(`reading packed ${archivePath} did not produce a regular file`);
  }
  return destinationPath;
}

export function assertPackedNativeProvenance(
  tarball,
  environment,
  { requireAggregate = false } = {},
) {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-packed-native-provenance-"));
  try {
    const manifestPath = join(temporaryDirectory, "manifest.json");
    const checksumsPath = join(temporaryDirectory, "checksums.json");
    const provenancePath = join(temporaryDirectory, "provenance.json");
    const licensePath = join(temporaryDirectory, "LICENSE");
    const noticePath = join(temporaryDirectory, "THIRD-PARTY-NOTICES");
    extractPackedFile(tarball, "package/dist/native/manifest.json", manifestPath, environment);
    extractPackedFile(tarball, "package/dist/native/checksums.json", checksumsPath, environment);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const config = JSON.parse(
      readFileSync(join(REPOSITORY_ROOT, "packages/sytui-host-node/native-artifacts.json"), "utf8"),
    );
    extractPackedFile(tarball, "package/dist/native/provenance.json", provenancePath, environment);
    extractPackedFile(tarball, "package/LICENSE", licensePath, environment);
    extractPackedFile(tarball, "package/THIRD-PARTY-NOTICES", noticePath, environment);
    if (!Array.isArray(config.cells) || !Array.isArray(manifest.artifacts)) {
      throw new Error("packed native provenance has incomplete cell records");
    }
    const checksums = JSON.parse(readFileSync(checksumsPath, "utf8"));
    const provenance = JSON.parse(readFileSync(provenancePath, "utf8"));
    const entries = new Set(
      spawnSync(TAR_COMMAND, ["-tf", tarball], {
        cwd: REPOSITORY_ROOT,
        env: environment,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      })
        .stdout.split(/\r?\n/u)
        .filter(Boolean),
    );
    if (requireAggregate) {
      assertNativeAggregateRecords({ config, manifest, checksums, provenance });
      const expectedNativeFiles = new Set([
        "package/dist/native/manifest.json",
        "package/dist/native/checksums.json",
        "package/dist/native/provenance.json",
        "package/dist/native/provenance-attestation.json",
        ...config.cells.flatMap((cell) => [
          `package/${cell.artifact}`,
          `package/${cell.attestation}`,
          `package/${cell.artifact}.sha256`,
        ]),
      ]);
      for (const entry of entries) {
        if (
          entry.startsWith("package/dist/native/") &&
          !entry.endsWith("/") &&
          !expectedNativeFiles.has(entry)
        ) {
          throw new Error(`packed native aggregate has an unlisted file: ${entry}`);
        }
      }
      for (const expected of expectedNativeFiles) {
        if (!entries.has(expected)) {
          throw new Error(`packed native aggregate is missing ${expected}`);
        }
      }
    }
    const records = new Map();
    for (const record of manifest.artifacts) {
      if (typeof record?.cell !== "string" || records.has(record.cell)) {
        throw new Error("packed native provenance has duplicate or malformed cell records");
      }
      records.set(record.cell, record);
    }
    const inventory = assertNativeDependencyInventory({ verifyLockedMetadata: false });
    let available = 0;
    const metadataPaths = new Map();
    for (const cell of config.cells) {
      const record = records.get(cell.id);
      if (record === undefined) throw new Error(`packed native provenance has no cell ${cell.id}`);
      if (record.artifact !== cell.artifact || record.attestation !== cell.attestation) {
        throw new Error(`packed native provenance cell ${cell.id} paths are stale`);
      }
      if (record.available !== true) {
        if (entries.has(`package/${cell.artifact}`) || entries.has(`package/${cell.attestation}`)) {
          throw new Error(`packed native provenance includes unavailable cell ${cell.id}`);
        }
        continue;
      }
      available += 1;
      const artifactPath = join(temporaryDirectory, `${cell.id}.node`);
      const metadataPath = join(temporaryDirectory, `${cell.id}.provenance.json`);
      extractPackedFile(tarball, `package/${cell.artifact}`, artifactPath, environment);
      extractPackedFile(tarball, `package/${cell.attestation}`, metadataPath, environment);
      metadataPaths.set(cell.id, metadataPath);
      if (requireAggregate) {
        const checksumPath = join(temporaryDirectory, `${cell.id}.node.sha256`);
        extractPackedFile(tarball, `package/${cell.artifact}.sha256`, checksumPath, environment);
        if (readFileSync(checksumPath, "utf8") !== `${record.sha256}  ${cell.artifact}\n`) {
          throw new Error(`packed native provenance checksum is stale for ${cell.id}`);
        }
      }
      assertNativeArtifactAttestation({
        artifactPath,
        artifactRelativePath: cell.artifact,
        metadataPath,
        manifestPath,
        checksumsPath,
        provenancePath,
        inventory,
        noticePath,
        noticeRoot: temporaryDirectory,
        expectedCell: cell,
        expectedTarget: {
          triple: cell.target,
          platform: cell.os,
          arch: cell.arch,
          libc: cell.libc ?? null,
        },
      });
    }
    if (available === 0) throw new Error("packed native provenance has no available cells");
    if (manifest.aggregate === true && available !== config.cells.length) {
      throw new Error("packed native aggregate does not contain every declared cell");
    }
    if (requireAggregate) {
      const compatibilityCell = config.cells.find(
        (cell) => cell.artifact === config.compatibilityArtifact,
      );
      if (compatibilityCell === undefined) {
        throw new Error("packed native aggregate has no compatibility cell");
      }
      const compatibilityMetadata = metadataPaths.get(compatibilityCell.id);
      if (compatibilityMetadata === undefined) {
        throw new Error("packed native aggregate compatibility metadata is missing");
      }
      const packedAttestationPath = join(temporaryDirectory, "provenance-attestation.json");
      extractPackedFile(
        tarball,
        "package/dist/native/provenance-attestation.json",
        packedAttestationPath,
        environment,
      );
      if (!readFileSync(packedAttestationPath).equals(readFileSync(compatibilityMetadata))) {
        throw new Error("packed native aggregate compatibility attestation is stale");
      }
    }
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
