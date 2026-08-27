import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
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

export function assertPackedNativeProvenance(tarball, environment) {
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
    const records = new Map();
    for (const record of manifest.artifacts) {
      if (typeof record?.cell !== "string" || records.has(record.cell)) {
        throw new Error("packed native provenance has duplicate or malformed cell records");
      }
      records.set(record.cell, record);
    }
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
    const inventory = assertNativeDependencyInventory({ verifyLockedMetadata: false });
    let available = 0;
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
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
