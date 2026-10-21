import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemovalStage, RemovalStageRecord } from "../src/private-runtime-removal-types.ts";

import { createCleanupBudget } from "../src/private-runtime-shared.ts";
import {
  recoverRemovalStageRecord,
  writeRemovalStageRecord,
} from "../src/private-runtime-removal-record.ts";
import { restorePrivateRuntimeDirectoryEntry } from "../src/private-runtime-removal-staging.ts";

import type * as Validation from "../src/private-runtime-removal-validation.ts";

const harness = vi.hoisted(() => {
  vi.resetModules();
  return {
    paths: new Map<number, string>(),
    owner: "dead",
    interrupt: false,
    collision: false,
  };
});
vi.mock("../src/private-runtime-process.ts", () => ({
  privateRuntimeProcessStatus: () => harness.owner,
  privateRuntimeProcessStartToken: () => "owner",
}));
vi.mock("../src/private-runtime-cleanup-journal.ts", () => ({
  closePrivateRuntimeCleanupStage: vi.fn<() => void>(),
  commitPrivateRuntimeRemovalStage: vi.fn<() => void>(),
  releasePrivateRuntimeCleanupStage: vi.fn<() => void>(),
  reservePrivateRuntimeCleanupStage: vi.fn<() => void>(),
}));
vi.mock("../src/private-runtime-removal-validation.ts", async (original) => {
  const actual = await original<typeof Validation>();
  const relative = (descriptor: number, name: string): string | null => {
    const parent = harness.paths.get(descriptor);
    return parent === undefined ? null : join(parent, name);
  };
  return {
    ...actual,
    descriptorRelativePath: relative,
    stageRecordPath: (stage: RemovalStage) =>
      stage.descriptor === null ? null : relative(stage.descriptor, ".sytui-remove-record"),
  };
});
vi.mock("../src/private-runtime-retirement.ts", () => ({
  retirePrivateRuntimeEntry: (
    source: string,
    device: number,
    inode: number,
    destination: string,
    parent: number,
    parentDevice: number,
    parentInode: number,
    _budget: unknown,
    _root: unknown,
    authority: { descriptor: number; device: number; inode: number },
  ) => {
    const sourceParent = fstatSync(authority.descriptor);
    const destinationParent = fstatSync(parent);
    const sourceStats = lstatSync(source);
    if (
      sourceParent.dev !== authority.device ||
      sourceParent.ino !== authority.inode ||
      destinationParent.dev !== parentDevice ||
      destinationParent.ino !== parentInode ||
      sourceStats.dev !== device ||
      sourceStats.ino !== inode
    )
      return { outcome: "retryable" };
    if (destination.endsWith("/.sytui-remove-record") && harness.interrupt) {
      if (harness.collision) writeFileSync(destination, "foreign", { mode: 0o600 });
      throw new Error("interrupted publication");
    }
    if (existsSync(destination)) return { outcome: "conflict" };
    // This mock models the cooperative no-replace contract; Linux probes use the real primitive.
    renameSync(source, destination);
    return { outcome: "retired" };
  },
}));

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("fixture value missing");
  return value;
}

const budget = (): ReturnType<typeof createCleanupBudget> => createCleanupBudget(1_000, 60_000);

describe("removal record and rollback", () => {
  let root = "";
  let stage: RemovalStage;
  let record: RemovalStageRecord;
  const platform = Object.getOwnPropertyDescriptor(process, "platform");

  beforeEach(() => {
    Object.defineProperty(process, "platform", { value: "linux", configurable: true });
    harness.owner = "dead";
    harness.interrupt = false;
    harness.collision = false;
    root = mkdtempSync(join(tmpdir(), "sytui-removal-record-"));
    const directory = join(root, "stage");
    mkdirSync(directory, { mode: 0o700 });
    const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
    const parentDescriptor = openSync(root, flags);
    const descriptor = openSync(directory, flags);
    harness.paths.set(parentDescriptor, root);
    harness.paths.set(descriptor, directory);
    const parent = fstatSync(parentDescriptor);
    const identity = fstatSync(descriptor);
    const path = join(directory, "entry");
    mkdirSync(path, { mode: 0o700 });
    const entryDescriptor = openSync(path, flags);
    const entry = fstatSync(entryDescriptor);
    stage = {
      parentDescriptor,
      parentPath: root,
      directory,
      descriptor,
      entryDescriptor,
      path,
      recordPath: join(directory, ".sytui-remove-record"),
      identity: { directoryDevice: identity.dev, directoryInode: identity.ino },
      ownerStartToken: "owner",
      cleanupJournal: null,
    };
    record = {
      ownerPid: process.pid,
      ownerStartToken: "owner",
      state: "prepared",
      parent: { directoryDevice: parent.dev, directoryInode: parent.ino },
      sourceName: "source",
      source: { directoryDevice: entry.dev, directoryInode: entry.ino },
      ownerRequired: false,
      lock: null,
    };
  });
  afterEach(() => {
    for (const descriptor of [stage.entryDescriptor, stage.descriptor, stage.parentDescriptor])
      if (descriptor !== null) closeSync(descriptor);
    harness.paths.clear();
    rmSync(root, { recursive: true, force: true });
    if (platform !== undefined) Object.defineProperty(process, "platform", platform);
  });

  function interruptTransition(): void {
    writeRemovalStageRecord(stage, record, budget());
    harness.interrupt = true;
    expect(() => writeRemovalStageRecord(stage, { ...record, state: "moved" }, budget())).toThrow(
      "interrupted publication",
    );
    harness.interrupt = false;
  }

  describe("removal journal publication", () => {
    it("publishes prepared then moved without replacing an occupied slot and keeps borrowed descriptors", () => {
      writeRemovalStageRecord(stage, record, budget());
      const old = lstatSync(stage.recordPath);
      writeRemovalStageRecord(stage, { ...record, state: "moved" }, budget());
      expect(readFileSync(stage.recordPath, "utf8")).toContain("state=moved\n");
      const retired = readdirSync(stage.directory).find((name) =>
        name.startsWith(".sytui-remove-record-"),
      );
      expect(retired).toBeDefined();
      expect(lstatSync(join(stage.directory, required(retired))).ino).toBe(old.ino);
      expect(fstatSync(stage.parentDescriptor).isDirectory()).toBe(true);
      expect(fstatSync(required(stage.descriptor)).ino).toBe(stage.identity.directoryInode);
    });
    it("recovers a missing canonical after old-record retirement", () => {
      interruptTransition();
      expect(existsSync(stage.recordPath)).toBe(false);
      expect(recoverRemovalStageRecord(stage, budget())).toEqual({ ...record, state: "moved" });
      expect(readFileSync(stage.recordPath, "utf8")).toContain("state=moved\n");
    });
    it("recovers an interrupted first publication without inventing a moved state", () => {
      harness.interrupt = true;
      expect(() => writeRemovalStageRecord(stage, record, budget())).toThrow(
        "interrupted publication",
      );
      harness.interrupt = false;
      expect(recoverRemovalStageRecord(stage, budget())).toEqual(record);
      expect(readFileSync(stage.recordPath, "utf8")).toContain("state=prepared\n");
    });
    it("refuses a valid canonical from another transaction and backward transitions", () => {
      writeRemovalStageRecord(stage, record, budget());
      const prepared = readFileSync(stage.recordPath);
      expect(() =>
        writeRemovalStageRecord(stage, { ...record, sourceName: "foreign" }, budget()),
      ).toThrow("record changed");
      expect(readFileSync(stage.recordPath)).toEqual(prepared);
      writeRemovalStageRecord(stage, { ...record, state: "moved" }, budget());
      const moved = readFileSync(stage.recordPath);
      expect(() => writeRemovalStageRecord(stage, record, budget())).toThrow("record changed");
      expect(readFileSync(stage.recordPath)).toEqual(moved);
    });
    it.each(["live", "unknown"])("retains interrupted records when owner status is %s", (owner) => {
      interruptTransition();
      harness.owner = owner;
      expect(recoverRemovalStageRecord(stage, budget())).toBeNull();
      expect(existsSync(stage.recordPath)).toBe(false);
      expect(readdirSync(stage.directory)).toHaveLength(3);
    });
    it("retains both records and a foreign publication collision", () => {
      harness.collision = true;
      interruptTransition();
      expect(recoverRemovalStageRecord(stage, budget())).toBeNull();
      expect(readFileSync(stage.recordPath, "utf8")).toBe("foreign");
      expect(readdirSync(stage.directory)).toHaveLength(4);
    });
    it("refuses conflicting temporary transaction identities", () => {
      interruptTransition();
      const name = readdirSync(stage.directory).find((entry) =>
        entry.startsWith(".sytui-remove-record-"),
      );
      const path = join(stage.directory, required(name));
      writeFileSync(
        path,
        readFileSync(path, "utf8").replace("source-name=source", "source-name=foreign"),
      );
      expect(recoverRemovalStageRecord(stage, budget())).toBeNull();
      expect(existsSync(stage.recordPath)).toBe(false);
    });
    it("preserves an invalid or foreign canonical record", () => {
      writeFileSync(stage.recordPath, "foreign", { mode: 0o600 });
      expect(() => writeRemovalStageRecord(stage, record, budget())).toThrow("record is invalid");
      expect(readFileSync(stage.recordPath, "utf8")).toBe("foreign");
    });
  });

  describe("staged removal rollback", () => {
    it("restores the exact staged identity to its absent original slot", () => {
      const destination = join(root, "source");
      writeFileSync(join(stage.path, "owned"), "staged-payload");
      restorePrivateRuntimeDirectoryEntry(stage, destination, record, budget());
      const restored = lstatSync(destination);
      expect([restored.dev, restored.ino]).toEqual([
        record.source.directoryDevice,
        record.source.directoryInode,
      ]);
      expect(readFileSync(join(destination, "owned"), "utf8")).toBe("staged-payload");
      expect(existsSync(stage.path)).toBe(false);
      expect(fstatSync(required(stage.entryDescriptor)).ino).toBe(record.source.directoryInode);
    });
    it("preserves the staged identity and a foreign destination", () => {
      const destination = join(root, "source");
      mkdirSync(destination, { mode: 0o700 });
      writeFileSync(join(destination, "foreign"), "foreign-payload");
      writeFileSync(join(stage.path, "owned"), "staged-payload");
      const foreign = lstatSync(destination);
      restorePrivateRuntimeDirectoryEntry(stage, destination, record, budget());
      const preserved = lstatSync(destination);
      expect([preserved.dev, preserved.ino]).toEqual([foreign.dev, foreign.ino]);
      expect(readFileSync(join(destination, "foreign"), "utf8")).toBe("foreign-payload");
      const staged = lstatSync(stage.path);
      expect([staged.dev, staged.ino]).toEqual([
        record.source.directoryDevice,
        record.source.directoryInode,
      ]);
      expect(readFileSync(join(stage.path, "owned"), "utf8")).toBe("staged-payload");
    });
    it("refuses a mismatched stage or original parent identity", () => {
      const destination = join(root, "source");
      restorePrivateRuntimeDirectoryEntry(
        stage,
        destination,
        {
          ...record,
          source: { ...record.source, directoryInode: record.source.directoryInode + 1 },
        },
        budget(),
      );
      restorePrivateRuntimeDirectoryEntry(
        stage,
        destination,
        {
          ...record,
          parent: { ...record.parent, directoryInode: record.parent.directoryInode + 1 },
        },
        budget(),
      );
      expect(existsSync(destination)).toBe(false);
      expect(lstatSync(stage.path).ino).toBe(record.source.directoryInode);
    });
  });
});
