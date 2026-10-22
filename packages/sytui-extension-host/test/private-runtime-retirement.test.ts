import fs, {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PRIVATE_RUNTIME_ROOT } from "../src/private-runtime-shared.ts";
import type {
  NativeRetirementRequest,
  NativeRetirementResult,
} from "../../sytui-host-node/src/native-retirement-types.ts";

describe("private runtime retirement", () => {
  it("borrows only the verified source authority without closing caller descriptors", async () => {
    const fixture = mkdtempSync(join(PRIVATE_RUNTIME_ROOT, "retirement-authority-"));
    const source = join(fixture, "source");
    const stage = join(fixture, "stage");
    const foreign = join(fixture, "foreign");
    for (const path of [source, stage, foreign]) mkdirSync(path, { mode: 0o700 });
    const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
    const sourceDescriptor = openSync(source, flags);
    const stageDescriptor = openSync(stage, flags);
    const foreignDescriptor = openSync(foreign, flags);
    const sourceStats = fstatSync(sourceDescriptor);
    const stageStats = fstatSync(stageDescriptor);
    const foreignStats = fstatSync(foreignDescriptor);
    const entry = join(source, "entry");
    writeFileSync(entry, "owned");
    const entryDescriptor = openSync(entry, constants.O_RDONLY | constants.O_NOFOLLOW);
    const entryStats = fstatSync(entryDescriptor);
    closeSync(entryDescriptor);
    const retire = vi.fn<(request: NativeRetirementRequest) => NativeRetirementResult>(
      (request: NativeRetirementRequest): NativeRetirementResult => ({
        outcome: "retired",
        device: request.sourceDevice,
        inode: request.sourceInode,
      }),
    );
    vi.resetModules();
    vi.doMock("@sytui/host-node/_private/native-retirement", () => ({
      retireNativeRuntimeEntry: retire,
      removeNativeRuntimeEntry: vi.fn<() => NativeRetirementResult>(() => ({
        outcome: "unsupported",
        device: null,
        inode: null,
      })),
    }));
    try {
      const { retirePrivateRuntimeEntry } = await import("../src/private-runtime-retirement.ts");
      const { createCleanupBudget } = await import("../src/private-runtime-shared.ts");
      const authority = {
        path: source,
        descriptor: sourceDescriptor,
        device: sourceStats.dev,
        inode: sourceStats.ino,
      };
      const invoke = (
        sourceAuthority: typeof authority | null,
        sourcePath = entry,
      ): NativeRetirementResult =>
        retirePrivateRuntimeEntry(
          sourcePath,
          entryStats.dev,
          entryStats.ino,
          join(stage, "entry"),
          stageDescriptor,
          stageStats.dev,
          stageStats.ino,
          createCleanupBudget(32, 60_000),
          null,
          sourceAuthority,
        );

      expect(invoke(authority)).toEqual({
        outcome: "retired",
        device: BigInt(entryStats.dev),
        inode: BigInt(entryStats.ino),
      });
      expect(retire).toHaveBeenCalledOnce();
      expect(retire.mock.calls[0]?.[0]).toMatchObject({
        parentDevice: BigInt(sourceStats.dev),
        parentInode: BigInt(sourceStats.ino),
        stageDevice: BigInt(stageStats.dev),
        stageInode: BigInt(stageStats.ino),
      });
      for (const invalid of [
        { ...authority, descriptor: foreignDescriptor },
        { ...authority, device: sourceStats.dev + 1 },
        { ...authority, inode: sourceStats.ino + 1 },
      ]) {
        expect(invoke(invalid)).toEqual({ outcome: "retryable", device: null, inode: null });
      }
      expect(retire).toHaveBeenCalledOnce();
      const ordinaryRename = vi.spyOn(fs, "renameSync");
      try {
        retire.mockImplementationOnce(() => {
          const cause = new Error("cross-device");
          Object.defineProperty(cause, "code", { value: "EXDEV" });
          throw cause;
        });
        expect(invoke(authority)).toEqual({ outcome: "retryable", device: null, inode: null });
        expect(retire).toHaveBeenCalledTimes(2);
        expect(ordinaryRename).not.toHaveBeenCalled();
        expect(readFileSync(entry, "utf8")).toBe("owned");
        expect(existsSync(join(stage, "entry"))).toBe(false);
      } finally {
        ordinaryRename.mockRestore();
      }
      const platform = process.platform;
      try {
        // The native seam is mocked; descriptor attestation still uses the real filesystem.
        Object.defineProperty(process, "platform", { value: "linux" });
        expect(invoke(null, `/proc/self/fd/${String(sourceDescriptor)}/entry`)).toEqual({
          outcome: "retired",
          device: BigInt(entryStats.dev),
          inode: BigInt(entryStats.ino),
        });
        expect(retire).toHaveBeenCalledTimes(3);
        expect(retire.mock.calls[2]?.[0]).toMatchObject({
          sourceParent: `/proc/self/fd/${String(sourceDescriptor)}`,
          parentDevice: BigInt(sourceStats.dev),
          parentInode: BigInt(sourceStats.ino),
        });
      } finally {
        Object.defineProperty(process, "platform", { value: platform });
      }
      const sourceAfter = fstatSync(sourceDescriptor);
      const stageAfter = fstatSync(stageDescriptor);
      const foreignAfter = fstatSync(foreignDescriptor);
      expect([sourceAfter.dev, sourceAfter.ino]).toEqual([sourceStats.dev, sourceStats.ino]);
      expect([stageAfter.dev, stageAfter.ino]).toEqual([stageStats.dev, stageStats.ino]);
      expect([foreignAfter.dev, foreignAfter.ino]).toEqual([foreignStats.dev, foreignStats.ino]);
      expect(foreignAfter.isDirectory()).toBe(true);
    } finally {
      vi.doUnmock("@sytui/host-node/_private/native-retirement");
      vi.resetModules();
      closeSync(foreignDescriptor);
      closeSync(stageDescriptor);
      closeSync(sourceDescriptor);
      rmSync(fixture, { force: true, recursive: true });
    }
  });
});
