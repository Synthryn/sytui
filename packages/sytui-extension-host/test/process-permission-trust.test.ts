import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("trusted Linux process permission images", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("node:child_process");
    vi.doUnmock("@sytui/host-node");
    vi.doUnmock("../src/private-runtime.ts");
    vi.doUnmock("../src/private-runtime-cleanup.ts");
  });

  it("rejects a writable sealed helper before attestation or launch", async () => {
    const root = mkdtempSync(join(tmpdir(), "sytui-permission-trust-"));
    const helperPaths: string[] = [];
    const releaseLease = vi.fn<(lease: object) => void>();
    const spawnSync = vi.fn<() => never>(() => {
      throw new Error("writable helper must not launch");
    });
    const originalPlatform = process.platform;
    try {
      Object.defineProperty(process, "platform", { configurable: true, value: "linux" });
      vi.doMock("node:child_process", () => ({ spawnSync }));
      vi.doMock("@sytui/host-node", () => ({
        createLinuxSealedExecutable(bytes: Uint8Array) {
          const path = join(root, `helper-${String(helperPaths.length)}`);
          const descriptor = openSync(
            path,
            constants.O_RDWR | constants.O_CREAT | constants.O_EXCL,
            0o700,
          );
          writeSync(descriptor, bytes);
          fchmodSync(descriptor, 0o700);
          helperPaths.push(path);
          return {
            fd: descriptor,
            size: bytes.byteLength,
            sha256: createHash("sha256").update(bytes).digest("hex"),
            seals: 0,
          };
        },
      }));
      vi.doMock("../src/private-runtime.ts", () => ({
        initializePrivateRuntime: vi.fn<() => void>(),
        createPrivateRuntimeLease: () => ({
          directory: root,
          directoryDevice: 0,
          directoryInode: 0,
          directoryDescriptor: -1,
          lockDevice: 0,
          lockInode: 0,
          lockDescriptor: -1,
          rootDescriptor: -1,
        }),
        releasePrivateRuntimeLease: releaseLease,
      }));
      vi.doMock("../src/private-runtime-cleanup.ts", () => ({
        closePrivateRuntimeDescriptor: (descriptor: number) => closeSync(descriptor),
      }));

      const { resolveTrustedNodeWorkerRuntime } = await import("../src/process-permission.ts");
      expect(resolveTrustedNodeWorkerRuntime()).toBeNull();
      expect(helperPaths).toHaveLength(1);
      expect(releaseLease).toHaveBeenCalledOnce();
      expect(spawnSync).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, "platform", {
        configurable: true,
        value: originalPlatform,
      });
      rmSync(root, { recursive: true, force: true });
    }
  });
});
