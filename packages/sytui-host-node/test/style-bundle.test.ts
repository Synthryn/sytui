import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  EmbeddedStyleBundleError,
  loadEmbeddedStyleBundle,
  type NativeStyleBundleMetadata,
} from "../src/index.ts";

interface BundleFixture {
  readonly artifactPath: string;
  readonly metadataPath: string;
  readonly bytes: Uint8Array;
  readonly validate: (bytes: Uint8Array) => NativeStyleBundleMetadata;
  readonly cleanup: () => void;
}

function bundleFixture(): BundleFixture {
  const directory = mkdtempSync(join(tmpdir(), "sytui-style-bundle-test-"));
  const artifactPath = join(directory, "style-bundle.bin");
  const metadataPath = join(directory, "style-bundle.json");
  const bytes = new Uint8Array([1, 2, 3]);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(artifactPath, bytes);
  writeFileSync(
    metadataPath,
    JSON.stringify({
      format: "sytui.style-bundle",
      revision: "0.1",
      bytes: bytes.byteLength,
      sha256,
      inputDigest: "b".repeat(64),
      bundleInputIdentity: "a".repeat(16),
    }),
  );
  return {
    artifactPath,
    metadataPath,
    bytes,
    validate: () => ({ revision: "0.1", bytes: 3, inputIdentity: "a".repeat(16) }),
    cleanup: () => rmSync(directory, { force: true, recursive: true }),
  };
}

describe("embedded style bundle loader", () => {
  it("reads one complete regular-file snapshot through the native admission seam", () => {
    const fixture = bundleFixture();
    try {
      expect(
        loadEmbeddedStyleBundle({
          artifactPath: fixture.artifactPath,
          validate: fixture.validate,
        }),
      ).toEqual(fixture.bytes);
    } finally {
      fixture.cleanup();
    }
  });

  it("admits an explicit bounded no-source fallback when the package artifact is absent", () => {
    const fixture = bundleFixture();
    try {
      rmSync(fixture.artifactPath);
      expect(
        loadEmbeddedStyleBundle({
          artifactPath: fixture.artifactPath,
          fallback: fixture.bytes,
          validate: fixture.validate,
        }),
      ).toEqual(fixture.bytes);
      expect(() =>
        loadEmbeddedStyleBundle({
          artifactPath: fixture.artifactPath,
          fallback: new Uint8Array(8 * 1024 * 1024 + 1),
          validate: fixture.validate,
        }),
      ).toThrowError(EmbeddedStyleBundleError);
    } finally {
      fixture.cleanup();
    }
  });

  it("rejects symlink and non-regular bundle artifacts", () => {
    const fixture = bundleFixture();
    try {
      const realPath = `${fixture.artifactPath}.real`;
      rmSync(fixture.artifactPath);
      writeFileSync(realPath, fixture.bytes);
      symlinkSync(realPath, fixture.artifactPath);
      expect(() =>
        loadEmbeddedStyleBundle({ artifactPath: fixture.artifactPath, validate: fixture.validate }),
      ).toThrowError(EmbeddedStyleBundleError);

      rmSync(fixture.artifactPath);
      mkdirSync(fixture.artifactPath);
      expect(() =>
        loadEmbeddedStyleBundle({ artifactPath: fixture.artifactPath, validate: fixture.validate }),
      ).toThrowError(EmbeddedStyleBundleError);
    } finally {
      fixture.cleanup();
    }
  });

  it("rejects symlink and oversized metadata snapshots", () => {
    const fixture = bundleFixture();
    try {
      const realPath = `${fixture.metadataPath}.real`;
      rmSync(fixture.metadataPath);
      writeFileSync(realPath, "{}");
      symlinkSync(realPath, fixture.metadataPath);
      expect(() =>
        loadEmbeddedStyleBundle({ artifactPath: fixture.artifactPath, validate: fixture.validate }),
      ).toThrowError(EmbeddedStyleBundleError);

      rmSync(fixture.metadataPath);
      writeFileSync(fixture.metadataPath, "x".repeat(64 * 1024 + 1));
      expect(() =>
        loadEmbeddedStyleBundle({ artifactPath: fixture.artifactPath, validate: fixture.validate }),
      ).toThrowError(EmbeddedStyleBundleError);
    } finally {
      fixture.cleanup();
    }
  });

  it.skipIf(process.platform === "win32")("rejects FIFO artifacts without blocking", () => {
    const fixture = bundleFixture();
    try {
      rmSync(fixture.artifactPath);
      execFileSync("mkfifo", [fixture.artifactPath]);
      expect(() =>
        loadEmbeddedStyleBundle({ artifactPath: fixture.artifactPath, validate: fixture.validate }),
      ).toThrowError(EmbeddedStyleBundleError);
    } finally {
      fixture.cleanup();
    }
  });
});
