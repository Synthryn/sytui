import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { extractPackedFile } from "./pack-native-extraction.mjs";

const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";

test("extracts a large packed member without buffering its bytes", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-check-test-"));
  try {
    const sourceDirectory = join(temporaryDirectory, "source");
    const artifactDirectory = join(sourceDirectory, "package", "dist", "native");
    const artifactPath = join(artifactDirectory, "large.node");
    const tarball = join(temporaryDirectory, "package.tgz");
    const extractedPath = join(temporaryDirectory, "extracted.node");
    mkdirSync(artifactDirectory, { recursive: true });
    const artifact = Buffer.alloc(2 * 1024 * 1024 + 17);
    for (let index = 0; index < artifact.length; index += 1) artifact[index] = index % 251;
    writeFileSync(artifactPath, artifact);
    const packed = spawnSync(TAR_COMMAND, ["-czf", tarball, "-C", sourceDirectory, "package"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.equal(packed.error, undefined, packed.error?.message);
    assert.equal(packed.status, 0, packed.stderr);

    extractPackedFile(tarball, "package/dist/native/large.node", extractedPath, process.env);
    const extracted = readFileSync(extractedPath);
    assert.equal(extracted.byteLength, artifact.byteLength);
    assert.equal(
      createHash("sha256").update(extracted).digest("hex"),
      createHash("sha256").update(artifact).digest("hex"),
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});
