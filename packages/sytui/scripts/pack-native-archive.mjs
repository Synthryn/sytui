import { spawnSync } from "node:child_process";

export function decompressPackedArchive(tarball, destination, environment) {
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      `const { createReadStream, createWriteStream } = require("node:fs");
       const { createGunzip } = require("node:zlib");
       const { pipeline } = require("node:stream/promises");
       pipeline(createReadStream(process.argv[1]), createGunzip(),
         createWriteStream(process.argv[2], { flags: "wx", mode: 0o600 }))
         .catch(error => { console.error(error.message); process.exitCode = 1; });`,
      tarball,
      destination,
    ],
    {
      env: environment,
      encoding: "utf8",
      stdio: ["ignore", "ignore", "pipe"],
      maxBuffer: 64 * 1024,
      timeout: 120_000,
      windowsHide: true,
    },
  );
  if (result.error !== undefined || result.status !== 0) {
    throw new Error("packed native provenance archive decompression failed", {
      cause: result.error ?? new Error(result.stderr),
    });
  }
}

export function assertPackedAggregateArchive(entries, config, includedCells) {
  const expectedNativeFiles = new Set([
    "package/dist/native/manifest.json",
    "package/dist/native/checksums.json",
    "package/dist/native/provenance.json",
    ...includedCells.flatMap((cell) => [
      `package/${cell.artifact}`,
      `package/${cell.attestation}`,
      `package/${cell.artifact}.sha256`,
    ]),
  ]);
  if (includedCells.some((cell) => cell.artifact === config.compatibilityArtifact)) {
    expectedNativeFiles.add("package/dist/native/provenance-attestation.json");
  }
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
