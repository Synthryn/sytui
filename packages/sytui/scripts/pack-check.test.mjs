import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { extractPackedFile } from "./pack-native-extraction.mjs";
import { assertLegalAssets } from "./pack-check.mjs";
import { PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT } from "./pack-extension-host-check.mjs";

const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";

test("checks source and native package notices against their canonical files", () => {
  const sourceDirectory = join(import.meta.dirname, "..");
  const nativeDirectory = join(sourceDirectory, "..", "sytui-host-node");
  for (const directory of [sourceDirectory, nativeDirectory]) {
    const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    assert.doesNotThrow(() => assertLegalAssets({ directory, manifest }));
  }
});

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

test("rejects an unsafe requested packed member before extraction", () => {
  assert.throws(
    () => extractPackedFile("unused.tgz", "package/../outside", "unused", process.env),
    /archive path is unsafe/u,
  );
});

test(
  "rejects symbolic links in a packed member archive",
  { skip: process.platform === "win32" },
  () => {
    const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-check-link-test-"));
    try {
      const sourceDirectory = join(temporaryDirectory, "source");
      const packageDirectory = join(sourceDirectory, "package");
      const tarball = join(temporaryDirectory, "package.tgz");
      const extractedPath = join(temporaryDirectory, "extracted.json");
      mkdirSync(packageDirectory, { recursive: true });
      writeFileSync(join(packageDirectory, "target.json"), "{}");
      symlinkSync("target.json", join(packageDirectory, "manifest.json"));
      const packed = spawnSync(TAR_COMMAND, ["-czf", tarball, "-C", sourceDirectory, "package"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      assert.equal(packed.error, undefined, packed.error?.message);
      assert.equal(packed.status, 0, packed.stderr);
      assert.throws(
        () => extractPackedFile(tarball, "package/manifest.json", extractedPath, process.env),
        /archive entry is a link/u,
      );
    } finally {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  },
);

test(
  "does not follow a symbolic-link extraction destination",
  { skip: process.platform === "win32" },
  () => {
    const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-check-destination-test-"));
    try {
      const sourceDirectory = join(temporaryDirectory, "source");
      const packageDirectory = join(sourceDirectory, "package");
      const tarball = join(temporaryDirectory, "package.tgz");
      const targetPath = join(temporaryDirectory, "outside.json");
      const extractedPath = join(temporaryDirectory, "extracted.json");
      mkdirSync(packageDirectory, { recursive: true });
      writeFileSync(join(packageDirectory, "manifest.json"), "{}");
      const packed = spawnSync(TAR_COMMAND, ["-czf", tarball, "-C", sourceDirectory, "package"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      assert.equal(packed.error, undefined, packed.error?.message);
      assert.equal(packed.status, 0, packed.stderr);
      writeFileSync(targetPath, "outside");
      symlinkSync(targetPath, extractedPath);
      assert.throws(
        () => extractPackedFile(tarball, "package/manifest.json", extractedPath, process.env),
        /destination is not a regular file/u,
      );
      assert.equal(readFileSync(targetPath, "utf8"), "outside");
    } finally {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  },
);

test("rejects duplicate packed member headers", { skip: process.platform === "win32" }, () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-check-duplicate-test-"));
  try {
    const sourceDirectory = join(temporaryDirectory, "source");
    const packageDirectory = join(sourceDirectory, "package");
    const rawArchive = join(temporaryDirectory, "package.tar");
    const tarball = join(temporaryDirectory, "package.tgz");
    const extractedPath = join(temporaryDirectory, "extracted.json");
    mkdirSync(packageDirectory, { recursive: true });
    writeFileSync(join(packageDirectory, "manifest.json"), "{}");
    const packed = spawnSync(TAR_COMMAND, ["-cf", rawArchive, "-C", sourceDirectory, "package"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.equal(packed.error, undefined, packed.error?.message);
    assert.equal(packed.status, 0, packed.stderr);
    const duplicate = spawnSync(
      TAR_COMMAND,
      ["-rf", rawArchive, "-C", sourceDirectory, "package/manifest.json"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    assert.equal(duplicate.error, undefined, duplicate.error?.message);
    assert.equal(duplicate.status, 0, duplicate.stderr);
    writeFileSync(tarball, gzipSync(readFileSync(rawArchive)));
    assert.throws(
      () => extractPackedFile(tarball, "package/manifest.json", extractedPath, process.env),
      /contains duplicate entry/u,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("packed primordial admission does not serialize a successful supervisor", () => {
  assert.doesNotMatch(
    PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT,
    /JSON\.stringify\(legitimateResult\)/u,
  );
  assert.match(
    PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT,
    /if \(!legitimateResult\.ok\) \{\s*assert\.fail\(/u,
  );
  assert.match(
    PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT,
    /serializeCanonicalJson\(\{\s*code: legitimateResult\.error\.code,/u,
  );
});
