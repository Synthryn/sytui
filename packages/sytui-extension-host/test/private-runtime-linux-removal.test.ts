import { deepStrictEqual } from "node:assert/strict";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NativeRetirementRequest } from "../../sytui-host-node/src/native-retirement-types.ts";
import type { NativeCleanupJournalHandle } from "../../sytui-host-node/src/native-cleanup-journal-types.ts";
import { createCleanupBudget, PRIVATE_RUNTIME_ROOT } from "../src/private-runtime-shared.ts";
import { removePrivateRuntimeDirectoryEntryAttested } from "../src/private-runtime-removal-attestation.ts";
import { loadNativeBinding } from "../../sytui-host-node/src/native-loader.ts";
import {
  createPrivateRuntimeLease,
  initializePrivateRuntime,
  releasePrivateRuntimeLease,
} from "../src/private-runtime.ts";
import {
  removePrivateRuntimeDirectory,
  closePrivateRuntimeQuarantine,
  reclaimPrivateRuntimeRemovalStage,
} from "../src/private-runtime-cleanup.ts";
import { reconcilePrivateRuntimeCleanupJournal } from "../src/private-runtime-cleanup-journal.ts";

const harness = vi.hoisted(() => {
  vi.resetModules();
  return {
    paths: new Map<number, string>(),
    failFinalization: false,
    failSync: false,
    injected: false,
    openJournal: (): NativeCleanupJournalHandle => {
      throw new Error("journal factory missing");
    },
  };
});
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof fs>();
  const path = (value: fs.PathLike): fs.PathLike => {
    if (typeof value !== "string") return value;
    const match = /^\/proc\/self\/fd\/(\d+)(?:\/(.*))?$/u.exec(value);
    if (match === null) return value;
    const parent = harness.paths.get(Number(match[1]));
    if (parent === undefined) throw new Error(`unretained descriptor: ${value}`);
    return match[2] === undefined ? parent : join(parent, match[2]);
  };
  return {
    ...actual,
    fsyncSync: (descriptor: number) => {
      if (harness.failSync) {
        harness.failSync = false;
        throw Object.assign(new Error("injected resumed cleanup failure"), { code: "EIO" });
      }
      actual.fsyncSync(descriptor);
    },
    fstatSync: (descriptor: number) => {
      const stats = actual.fstatSync(descriptor);
      const retained = harness.paths.get(descriptor);
      if (stats.isDirectory() && retained !== undefined && !actual.existsSync(retained))
        stats.nlink = 0;
      return stats;
    },
    openSync: (value: fs.PathLike, flags: number, mode?: number) => {
      const resolved = path(value);
      const descriptor = actual.openSync(resolved, flags, mode);
      if (typeof resolved === "string") harness.paths.set(descriptor, resolved);
      return descriptor;
    },
    closeSync: (descriptor: number) => {
      actual.closeSync(descriptor);
      harness.paths.delete(descriptor);
    },
    lstatSync: (value: fs.PathLike) => {
      const stats = actual.lstatSync(path(value));
      if (typeof value !== "string" || !/^\/proc\/self\/fd\/\d+$/u.test(value)) return stats;
      Object.defineProperties(stats, {
        isDirectory: { value: () => false },
        isSymbolicLink: { value: () => true },
      });
      return stats;
    },
    existsSync: (value: fs.PathLike) => actual.existsSync(path(value)),
    linkSync: (source: fs.PathLike, destination: fs.PathLike) =>
      actual.linkSync(path(source), path(destination)),
    renameSync: (source: fs.PathLike, destination: fs.PathLike) =>
      actual.renameSync(path(source), path(destination)),
    mkdirSync: (value: fs.PathLike, options?: fs.MakeDirectoryOptions) =>
      actual.mkdirSync(path(value), options),
    mkdtempSync: (value: string) => {
      const resolved = String(path(value));
      const created = actual.mkdtempSync(resolved);
      return value + created.slice(resolved.length);
    },
    opendirSync: (value: fs.PathLike, options?: fs.OpenDirOptions) =>
      actual.opendirSync(path(value), options),
    rmdirSync: (value: fs.PathLike) => {
      const resolved = path(value);
      if (
        harness.failFinalization &&
        typeof resolved === "string" &&
        /\/\.sytui-remove-[^/]+$/u.test(resolved)
      ) {
        harness.failFinalization = false;
        harness.injected = true;
        throw new Error("injected stage finalization failure");
      }
      return actual.rmdirSync(resolved);
    },
    unlinkSync: (value: fs.PathLike) => actual.unlinkSync(path(value)),
  };
});
vi.mock("@sytui/host-node/_private/native-retirement", () => ({
  retireNativeRuntimeEntry: (request: NativeRetirementRequest) => {
    const resolve = (value: string): string => {
      const descriptor = Number(value.slice("/proc/self/fd/".length));
      const path = harness.paths.get(descriptor);
      if (path === undefined) throw new Error("native parent descriptor missing");
      return path;
    };
    const source = join(resolve(request.sourceParent), request.sourceName);
    const destination = join(resolve(request.stageParent), request.stageName);
    const sourceStats = fs.lstatSync(source);
    const parent = fs.lstatSync(dirname(source));
    const stage = fs.lstatSync(dirname(destination));
    deepStrictEqual(
      [BigInt(parent.dev), BigInt(parent.ino)],
      [request.parentDevice, request.parentInode],
    );
    deepStrictEqual(
      [BigInt(stage.dev), BigInt(stage.ino)],
      [request.stageDevice, request.stageInode],
    );
    deepStrictEqual(
      [BigInt(sourceStats.dev), BigInt(sourceStats.ino)],
      [request.sourceDevice, request.sourceInode],
    );
    if (fs.existsSync(destination)) return { outcome: "conflict", device: null, inode: null };
    fs.renameSync(source, destination);
    // Retained descriptors follow the renamed inode, not its old spelling.
    for (const [descriptor, path] of harness.paths) {
      if (path === source || path.startsWith(`${source}/`))
        harness.paths.set(descriptor, destination + path.slice(source.length));
    }
    return { outcome: "retired", device: request.sourceDevice, inode: request.sourceInode };
  },
  removeNativeRuntimeEntry: () => ({ outcome: "preserved", device: null, inode: null }),
}));
vi.mock("../src/private-runtime-process.ts", () => ({
  privateRuntimeProcessStartToken: () => "owner",
  privateRuntimeProcessStatus: () => "dead",
}));
vi.mock("@sytui/host-node/_private/native-cleanup-journal", () => ({
  openNativeCleanupJournal: () => harness.openJournal(),
}));

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("fixture value missing");
  return value;
}

function selectNativeJournal(): void {
  harness.openJournal = required(loadNativeBinding().createCleanupJournal);
}

function closeQuarantine(result: {
  readonly quarantine: Parameters<typeof closePrivateRuntimeQuarantine>[0] | null;
}): void {
  if (result.quarantine !== null) closePrivateRuntimeQuarantine(result.quarantine);
}

describe("Linux removal descriptor lifecycle", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  afterEach(() => {
    if (platform !== undefined) Object.defineProperty(process, "platform", platform);
    vi.restoreAllMocks();
    harness.failFinalization = false;
    harness.failSync = false;
  });

  it.each([
    { failFinalization: false, stageCount: 0, records: [], states: [], journalOutcome: "disposed" },
    {
      failFinalization: true,
      stageCount: 1,
      records: [".sytui-remove-record"],
      states: ["state=moved"],
      journalOutcome: "retained",
    },
  ])(
    "removes an empty directory with durable recovery: $failFinalization",
    ({ failFinalization, stageCount, records, states, journalOutcome }) => {
      selectNativeJournal();
      const root = fs.mkdtempSync(join(PRIVATE_RUNTIME_ROOT, "sytui-node-worker-2000000000-"));
      const source = join(root, "source");
      fs.mkdirSync(source, { mode: 0o700 });
      const descriptor = fs.openSync(
        root,
        fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
      );
      const stats = fs.lstatSync(source);
      harness.failFinalization = failFinalization;
      harness.injected = false;
      try {
        Object.defineProperty(process, "platform", { value: "linux" });
        const removed = removePrivateRuntimeDirectoryEntryAttested(
          descriptor,
          "source",
          { directoryDevice: stats.dev, directoryInode: stats.ino },
          createCleanupBudget(4096, 60_000),
          source,
        );
        expect(removed).toBe(true);
        expect(harness.injected).toBe(failFinalization);
        expect(fs.existsSync(source)).toBe(false);
        const stages = fs.readdirSync(root);
        expect(stages).toHaveLength(stageCount);
        expect(stages.flatMap((stage) => fs.readdirSync(join(root, stage)))).toEqual(records);
        expect(
          stages.flatMap((stage) =>
            fs
              .readdirSync(join(root, stage))
              .map((name) => fs.readFileSync(join(root, stage, name), "utf8").split("\n")[1]),
          ),
        ).toEqual(states);
        expect(fs.fstatSync(descriptor).isDirectory()).toBe(true);
        expect(reconcilePrivateRuntimeCleanupJournal()).toBe(journalOutcome);
        for (const stage of stages)
          reclaimPrivateRuntimeRemovalStage(
            descriptor,
            join(root, stage),
            createCleanupBudget(4096, 60_000),
          );
        expect(fs.readdirSync(root)).toEqual([]);
        expect(reconcilePrivateRuntimeCleanupJournal()).toBe("disposed");
      } finally {
        fs.closeSync(descriptor);
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("retires a leased payload while preserving its mutable owner backup", () => {
    selectNativeJournal();
    Object.defineProperty(process, "platform", { value: "linux" });
    initializePrivateRuntime(() => {});
    const lease = required(createPrivateRuntimeLease());
    const owner = fs.readFileSync(join(lease.directory, ".sytui-owner"));
    fs.chmodSync(lease.directory, 0o500);
    const result = removePrivateRuntimeDirectory(
      lease.directory,
      lease,
      lease.lockDescriptor,
      createCleanupBudget(4096, 60_000),
      null,
      owner,
    );
    try {
      expect(result.quarantine?.payloadMoved).toBe(true);
      expect(result.quarantine?.payloadRemoved).toBe(true);
      expect(fs.existsSync(lease.directory)).toBe(false);
      expect(reconcilePrivateRuntimeCleanupJournal()).toBe("preserved");
      expect(
        fs.readdirSync(PRIVATE_RUNTIME_ROOT).filter((name) => name.startsWith(".sytui-remove-")),
      ).toEqual([]);
    } finally {
      closeQuarantine(result);
      releasePrivateRuntimeLease(lease);
    }
  });

  it("leaves a Linux payload untouched when its cleanup deadline has expired", () => {
    selectNativeJournal();
    Object.defineProperty(process, "platform", { value: "linux" });
    vi.spyOn(process.hrtime, "bigint").mockReturnValue(process.hrtime.bigint());
    initializePrivateRuntime(() => {});
    const lease = required(createPrivateRuntimeLease());
    const owner = fs.readFileSync(join(lease.directory, ".sytui-owner"));
    const budget = createCleanupBudget(4096, 0);
    try {
      const result = removePrivateRuntimeDirectory(
        lease.directory,
        lease,
        lease.lockDescriptor,
        budget,
        null,
        owner,
      );
      expect(result).toEqual({ removed: false, quarantine: null });
      expect(budget.work).toBe(0);
      expect(fs.readFileSync(join(lease.directory, ".sytui-owner"))).toEqual(owner);
    } finally {
      releasePrivateRuntimeLease(lease);
    }
  });

  it.each([
    { cutoff: 11, entries: 0, moved: false },
    { cutoff: 20, entries: 1, moved: true },
    { cutoff: 64, entries: 32, moved: true },
  ])(
    "resumes Linux cleanup after $cutoff work units and manual backup recovery",
    ({ cutoff, entries, moved }) => {
      selectNativeJournal();
      Object.defineProperty(process, "platform", { value: "linux" });
      vi.spyOn(process.hrtime, "bigint").mockReturnValue(process.hrtime.bigint());
      initializePrivateRuntime(() => {});
      const lease = required(createPrivateRuntimeLease());
      for (let index = 0; index < entries; index += 1)
        fs.writeFileSync(join(lease.directory, `entry-${String(index)}`), "payload");
      const owner = fs.readFileSync(join(lease.directory, ".sytui-owner"));
      let result = removePrivateRuntimeDirectory(
        lease.directory,
        lease,
        lease.lockDescriptor,
        createCleanupBudget(cutoff, 250),
        null,
        owner,
      );
      let quarantine = required(result.quarantine);
      const quarantines = new Set([quarantine]);
      try {
        expect(result.removed).toBe(false);
        expect(quarantine.payloadMoved).toBe(moved);
        expect(fs.existsSync(lease.directory)).toBe(!moved);
        harness.failSync = true;
        result = removePrivateRuntimeDirectory(
          lease.directory,
          lease,
          lease.lockDescriptor,
          createCleanupBudget(4096, 250),
          quarantine,
          owner,
        );
        expect(harness.failSync).toBe(false);
        expect(result.removed).toBe(false);
        expect(result.quarantine).toBe(quarantine);
        result = removePrivateRuntimeDirectory(
          lease.directory,
          lease,
          lease.lockDescriptor,
          createCleanupBudget(4096, 250),
          quarantine,
          owner,
        );
        quarantine = required(result.quarantine);
        quarantines.add(quarantine);
        expect(quarantine.payloadRemoved).toBe(true);
        expect(reconcilePrivateRuntimeCleanupJournal()).toBe("preserved");
        const stages = fs
          .readdirSync(quarantine.parent)
          .filter((name) => name.startsWith(".sytui-owner-backup-remove-"));
        expect(stages).toHaveLength(1);
        const journal = harness.openJournal();
        try {
          for (const name of stages) {
            const path = join(quarantine.parent, name);
            const stats = fs.lstatSync(path);
            expect(journal.attestPreserved(BigInt(stats.dev), BigInt(stats.ino)).outcome).toBe(
              "preserved",
            );
            fs.rmSync(path, { recursive: true });
            expect(journal.finalize(BigInt(stats.dev), BigInt(stats.ino)).outcome).toBe("disposed");
          }
        } finally {
          journal.close();
        }
        result = removePrivateRuntimeDirectory(
          lease.directory,
          lease,
          lease.lockDescriptor,
          createCleanupBudget(4096, 250),
          quarantine,
          owner,
        );
        expect(result.removed).toBe(true);
        expect(fs.existsSync(quarantine.parent)).toBe(false);
      } finally {
        for (const retained of quarantines) closeQuarantine({ quarantine: retained });
        releasePrivateRuntimeLease(lease);
      }
    },
  );

  it("recovers an interrupted symlink beyond 5,000 root entries through Linux startup", async () => {
    selectNativeJournal();
    const quarantine = fs.mkdtempSync(
      join(PRIVATE_RUNTIME_ROOT, "sytui-node-worker-quarantine-2000000000-"),
    );
    const target = fs.mkdtempSync(join(PRIVATE_RUNTIME_ROOT, "target-"));
    const ownerBytes = Buffer.from("sytui-node-worker-owner-v1\npid=2000000000\nstart=dead\n");
    fs.writeFileSync(join(quarantine, ".sytui-owner"), ownerBytes, { mode: 0o600 });
    const trash = join(quarantine, ".sytui-trash");
    fs.mkdirSync(trash, { mode: 0o700 });
    const trashStats = fs.lstatSync(trash);
    fs.writeFileSync(
      join(quarantine, ".sytui-trash-receipt"),
      `sytui-node-worker-trash-v1\nstate=present\ndirectory-dev=${String(trashStats.dev)}\ndirectory-ino=${String(trashStats.ino)}\n`,
      { mode: 0o600 },
    );
    fs.writeFileSync(join(target, "marker"), "preserved");
    fs.symlinkSync(target, join(trash, "entry-0"));
    Object.defineProperty(process, "platform", { value: "linux" });
    vi.spyOn(process.hrtime, "bigint").mockReturnValue(process.hrtime.bigint());
    const noise = Array.from({ length: 5_000 }, (_, index) => `${target}-noise-${String(index)}`);
    for (const path of noise) fs.writeFileSync(path, "x");
    try {
      vi.resetModules();
      // Reimport so startup uses the Linux deadline, not the host platform's constants.
      const runtime = await import("../src/private-runtime.ts");
      runtime.initializePrivateRuntime();
      expect(fs.existsSync(quarantine)).toBe(false);
      expect(fs.readFileSync(join(target, "marker"), "utf8")).toBe("preserved");
    } finally {
      for (const path of noise) fs.unlinkSync(path);
      fs.rmSync(quarantine, { recursive: true, force: true });
      fs.rmSync(target, { recursive: true, force: true });
    }
  });
});
