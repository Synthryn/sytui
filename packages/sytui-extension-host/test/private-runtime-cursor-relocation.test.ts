import assert from "node:assert/strict";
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
import type * as Fs from "node:fs";
import type * as Validation from "../src/private-runtime-removal-validation.ts";
import type { NativeCleanupJournalHandle } from "../../sytui-host-node/src/native-cleanup-journal-types.ts";
import type { ScavengeParent, ScavengeCursorLocation } from "../src/private-runtime-scavenge.ts";
import { createCleanupBudget } from "../src/private-runtime-shared.ts";
import { recoverScavengeCursorRetiredStages } from "../src/private-runtime-scavenge-cursor.ts";

const harness = vi.hoisted(() => {
  vi.resetModules();
  return {
    paths: new Map<number, string>(),
    root: "",
    reserved: 0,
    live: 0,
    acquisition: "retained",
    reconciliation: "disposed",
    interrupt: false,
    moves: 0,
  };
});
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof Fs>();
  return {
    ...actual,
    openSync: (path: string, flags: number, mode?: number): number => {
      const descriptor = actual.openSync(path, flags, mode);
      harness.paths.set(descriptor, path);
      return descriptor;
    },
    closeSync: (descriptor: number): void => {
      harness.paths.delete(descriptor);
      actual.closeSync(descriptor);
    },
  };
});
vi.mock("../src/private-runtime-process.ts", () => ({
  privateRuntimeProcessStartToken: () => "owner",
  privateRuntimeProcessStatus: () => "dead",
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
    stageRecordPath: (stage: { descriptor: number | null }) =>
      stage.descriptor === null ? null : relative(stage.descriptor, ".sytui-remove-record"),
  };
});
vi.mock("@sytui/host-node/_private/native-cleanup-journal", () => ({
  openNativeCleanupJournal: (): never => {
    throw new Error("runtime journal must not open");
  },
  openNativeScavengeCursorCleanupJournal: (location: {
    device: bigint;
    inode: bigint;
  }): NativeCleanupJournalHandle => {
    const root = lstatSync(harness.root);
    assert.deepEqual(location, { device: BigInt(root.dev), inode: BigInt(root.ino) });
    const result = (
      outcome: "unknown" | "disposed" | "retained" | "preserved" | "busy" | "cap",
    ) => ({ outcome, reserved: harness.reserved, live: harness.live });
    return {
      outcome:
        harness.acquisition === "busy"
          ? "busy"
          : harness.acquisition === "unknown"
            ? "unknown"
            : "retained",
      root: harness.root,
      reconcile: () =>
        result(
          harness.reconciliation === "unknown"
            ? "unknown"
            : harness.live
              ? "preserved"
              : "disposed",
        ),
      reserve: () => {
        if (harness.acquisition === "cap") return result("cap");
        if (harness.reconciliation === "unknown") return result("unknown");
        harness.reserved++;
        return result("retained");
      },
      commit: (_kind, device, inode) => {
        const name = readdirSync(harness.root).find((entry) => {
          const stats = lstatSync(join(harness.root, entry));
          return BigInt(stats.dev) === device && BigInt(stats.ino) === inode;
        });
        if (name === undefined) throw new Error("committed container missing");
        assert.match(
          readFileSync(join(harness.root, name, ".sytui-remove-record"), "utf8"),
          /state=moved\n/u,
        );
        harness.reserved--;
        harness.live++;
        return result("retained");
      },
      preserve: () => result("preserved"),
      attestPreserved: () => result("preserved"),
      finalize: (): never => {
        throw new Error("cursor relocation must not dispose");
      },
      close: (): void => {},
    };
  },
}));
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
    root: { path: string; device: number; inode: number } | null,
    authority?: { descriptor: number; device: number; inode: number },
  ) => {
    assert.equal(root?.path, harness.root);
    const rootStats = lstatSync(harness.root);
    assert.equal(root?.device, rootStats.dev);
    assert.equal(root?.inode, rootStats.ino);
    if (authority !== undefined) {
      assert.equal(fstatSync(authority.descriptor).ino, authority.inode);
      assert.equal(fstatSync(authority.descriptor).dev, authority.device);
    } else {
      assert.equal(destination, join(harness.root, ".sytui-scavenge-cursor"));
      assert.equal(authority, undefined);
    }
    assert.equal(fstatSync(parent).ino, parentInode);
    assert.equal(fstatSync(parent).dev, parentDevice);
    const stats = lstatSync(source);
    if (stats.dev !== device || stats.ino !== inode || existsSync(destination))
      return { outcome: "conflict" };
    if (harness.interrupt && destination.endsWith("/entry")) {
      harness.reconciliation = "unknown";
      return { outcome: "retryable" };
    }
    // Cooperative no-replace fixture only; native atomicity is a separate Linux gate.
    renameSync(source, destination);
    harness.moves++;
    return { outcome: "retired" };
  },
}));

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("fixture value missing");
  return value;
}
const budget = (): ReturnType<typeof createCleanupBudget> => createCleanupBudget(1_000, 60_000);

describe("cursor-root removal relocation", () => {
  let parent: ScavengeParent;
  let location: ScavengeCursorLocation;
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const originalName = ".sytui-scavenge-cursor-retired-1-test";
  beforeEach(() => {
    Object.defineProperty(process, "platform", { value: "linux", configurable: true });
    vi.spyOn(process.hrtime, "bigint").mockReturnValue(1n);
    harness.root = mkdtempSync(join(tmpdir(), "sytui-cursor-relocation-"));
    harness.reserved = 0;
    harness.live = 0;
    harness.moves = 0;
    harness.acquisition = "retained";
    harness.reconciliation = "disposed";
    harness.interrupt = false;
    const descriptor = openSync(
      harness.root,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    const stats = fstatSync(descriptor);
    location = {
      path: harness.root,
      descriptor,
      device: stats.dev,
      inode: stats.ino,
      ownsDescriptor: false,
    };
    parent = { ...location, cursor: location };
    mkdirSync(join(harness.root, originalName), { mode: 0o700 });
  });
  afterEach(() => {
    for (const descriptor of harness.paths.keys()) closeSync(descriptor);
    rmSync(harness.root, { recursive: true, force: true });
    if (platform !== undefined) Object.defineProperty(process, "platform", platform);
    vi.restoreAllMocks();
  });
  it("removes the original path while preserving the exact directory and old cursor in v1 layout", () => {
    const original = join(harness.root, originalName);
    const identity = lstatSync(original);
    writeFileSync(join(original, ".sytui-scavenge-cursor"), "old", { mode: 0o600 });
    writeFileSync(join(harness.root, ".sytui-scavenge-cursor"), "current", { mode: 0o600 });
    writeFileSync(join(harness.root, "unrelated"), "keep");
    recoverScavengeCursorRetiredStages(parent, budget());
    expect(existsSync(original)).toBe(false);
    const container = required(
      readdirSync(harness.root).find((name) => name.startsWith(".sytui-remove-")),
    );
    const relocated = join(harness.root, container, "entry");
    expect(lstatSync(relocated).ino).toBe(identity.ino);
    expect(lstatSync(relocated).dev).toBe(identity.dev);
    expect(readFileSync(join(relocated, ".sytui-scavenge-cursor"), "utf8")).toBe("old");
    expect(readFileSync(join(harness.root, ".sytui-scavenge-cursor"), "utf8")).toBe("current");
    expect(readFileSync(join(harness.root, "unrelated"), "utf8")).toBe("keep");
    const entries = readdirSync(harness.root);
    recoverScavengeCursorRetiredStages(parent, budget());
    expect(readdirSync(harness.root)).toEqual(entries);
    expect(harness.reserved).toBe(0);
    expect(harness.live).toBe(1);
  });
  it("restores a missing canonical cursor before relocating its distinct-root retirement stage", () => {
    const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-cursor-runtime-"));
    const descriptor = openSync(
      runtimeRoot,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    const stats = fstatSync(descriptor);
    const distinctParent = {
      path: runtimeRoot,
      descriptor,
      device: stats.dev,
      inode: stats.ino,
      cursor: location,
    };
    const original = join(harness.root, originalName);
    const stageIdentity = lstatSync(original);
    const stagedCursor = join(original, ".sytui-scavenge-cursor");
    const bytes = "sytui-scavenge-cursor-v3\npartition=0\nstart\n";
    writeFileSync(stagedCursor, bytes, { mode: 0o600 });
    const identity = lstatSync(stagedCursor);
    try {
      recoverScavengeCursorRetiredStages(distinctParent, budget());
      const canonical = join(harness.root, ".sytui-scavenge-cursor");
      expect(readFileSync(canonical, "utf8")).toBe(bytes);
      expect(lstatSync(canonical).dev).toBe(identity.dev);
      expect(lstatSync(canonical).ino).toBe(identity.ino);
      expect(existsSync(original)).toBe(false);
      expect(readdirSync(runtimeRoot)).toEqual([]);
      const container = required(
        readdirSync(harness.root).find((name) => name.startsWith(".sytui-remove-")),
      );
      const relocated = join(harness.root, container, "entry");
      expect(lstatSync(relocated).dev).toBe(stageIdentity.dev);
      expect(lstatSync(relocated).ino).toBe(stageIdentity.ino);
      expect(readdirSync(relocated)).toEqual([]);
      expect(harness.reserved).toBe(0);
      expect(harness.live).toBe(1);
    } finally {
      closeSync(descriptor);
      rmSync(runtimeRoot, { recursive: true, force: true });
    }
  });
  it.each(["busy", "cap", "unknown"])(
    "preserves the original without containers when acquisition is %s",
    (outcome) => {
      harness.acquisition = outcome;
      recoverScavengeCursorRetiredStages(parent, budget());
      expect(readdirSync(harness.root)).toEqual([originalName]);
      expect(harness.reserved).toBe(0);
      expect(harness.moves).toBe(0);
    },
  );
  it("preserves prepared uncertainty and never allocates a replacement on repetition", () => {
    harness.interrupt = true;
    recoverScavengeCursorRetiredStages(parent, budget());
    const entries = readdirSync(harness.root);
    expect(entries).toHaveLength(2);
    expect(existsSync(join(harness.root, originalName))).toBe(true);
    expect(harness.reserved).toBe(1);
    expect(harness.live).toBe(0);
    recoverScavengeCursorRetiredStages(parent, budget());
    expect(readdirSync(harness.root)).toEqual(entries);
    expect(harness.reserved).toBe(1);
  });
  it("does not allocate for foreign contents, replaced cursor-root identity, or exhausted budget", () => {
    writeFileSync(join(harness.root, originalName, "foreign"), "keep");
    recoverScavengeCursorRetiredStages(parent, budget());
    expect(readdirSync(harness.root)).toEqual([originalName]);
    recoverScavengeCursorRetiredStages(
      {
        ...parent,
        cursor: { ...location, inode: parent.inode + 1 },
      },
      budget(),
    );
    recoverScavengeCursorRetiredStages(parent, createCleanupBudget(0, 60_000));
    expect(readdirSync(harness.root)).toEqual([originalName]);
    expect(harness.reserved).toBe(0);
    expect(readFileSync(join(harness.root, originalName, "foreign"), "utf8")).toBe("keep");
  });
});
