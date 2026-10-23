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
