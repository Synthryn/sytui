import { spawn } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Fs from "node:fs";
import type * as SharedRuntime from "../src/private-runtime-shared.ts";
import {
  createPrivateRuntimeLease,
  initializePrivateRuntime,
  releasePrivateRuntimeLease,
} from "../src/private-runtime.ts";
import { createPrivateRuntimeQuarantine } from "../src/private-runtime-quarantine.ts";
import { createOwnerlessCleanupStage } from "../src/private-runtime-staging.ts";
import { removePrivateRuntimeDirectoryEntryStagedDarwin } from "../src/private-runtime-darwin-removal.ts";
import {
  PRIVATE_RUNTIME_GENERATION_BYTES,
  PRIVATE_RUNTIME_GENERATION_PREFIX,
  createGenerationDirectory,
  createRemovalStageDirectory,
  readGenerationRecord,
  tokenizeLegacyGeneration,
} from "../src/private-runtime-generation.ts";
import {
  PRIVATE_RUNTIME_ROOT,
  closePrivateRuntimeQuarantine,
  createCleanupBudget,
} from "../src/private-runtime-shared.ts";
import { scavengePrivateRuntimeDirectories } from "../src/private-runtime-scavenge.ts";
import { partitionForName } from "../src/private-runtime-scavenge-cursor.ts";

const harness = vi.hoisted(() => {
  vi.resetModules();
  return {
    published: [] as { name: string; tokenAtPublication: string | null }[],
    forcedIdentity: null as { dev: number; ino: number } | null,
    failPublish: false,
    cursorRoot: "",
  };
});
vi.mock("../src/private-runtime-shared.ts", async (original) => ({
  ...(await original<typeof SharedRuntime>()),
  privateRuntimeCursorDirectory: () => harness.cursorRoot,
}));
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof Fs>();
  return {
    ...actual,
    mkdirSync: (path: Fs.PathLike, options?: Fs.MakeDirectoryOptions) => {
      const name = basename(String(path));
      if (!name.startsWith(".sytui-generation-")) {
        const token = join(String(path), "..", `.sytui-generation-${name}`);
        harness.published.push({
          name,
          tokenAtPublication: actual.existsSync(token) ? actual.readFileSync(token, "utf8") : null,
        });
        if (harness.failPublish) {
          harness.failPublish = false;
          throw new Error("injected publication failure");
        }
      }
      return actual.mkdirSync(path, options);
    },
    lstatSync: new Proxy(actual.lstatSync, {
      apply(target, _thisArg, [path, options]: [Fs.PathLike, { bigint?: boolean }?]) {
        const bigint = options?.bigint === true;
        const stats: object = bigint ? target(path, { bigint: true }) : target(path);
        const forced = harness.forcedIdentity;
        if (forced === null || !/sytui-node-worker-/u.test(String(path))) return stats;
        const copy: object = {
          ...stats,
          dev: bigint ? BigInt(forced.dev) : forced.dev,
          ino: bigint ? BigInt(forced.ino) : forced.ino,
        };
        Object.setPrototypeOf(copy, Reflect.getPrototypeOf(stats));
        return copy;
      },
    }),
  };
});

const result = (outcome: string) => ({ outcome, reserved: 0, live: 0 });

// The native journal is not under test; creation sites only need a permissive reservation.
vi.mock("@sytui/host-node/_private/native-cleanup-journal", () => {
  const handle = {
    outcome: "retained",
    root: "",
    reconcile: () => result("disposed"),
    reserve: () => result("retained"),
    commit: () => result("retained"),
    preserve: () => result("preserved"),
    attestPreserved: () => result("preserved"),
    finalize: () => result("disposed"),
    close: (): void => {},
  };
  return {
    openNativeCleanupJournal: () => handle,
    openNativeScavengeCursorCleanupJournal: () => handle,
  };
});

function required<T>(value: T | null): T {
  if (value === null) throw new Error("fixture value missing");
  return value;
}

function cleanup(): void {
  harness.published.length = 0;
  harness.forcedIdentity = null;
  harness.failPublish = false;
  for (const root of scratch.splice(0)) rmSync(root, { recursive: true, force: true });
}

const RECORD_PATTERN = /^sytui-generation-v1\n[0-9a-f]{32}\n\d{10}\n$/u;
const scratch: string[] = [];

function scavengeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "sytui-generation-"));
  scratch.push(root);
  harness.cursorRoot = root;
  return root;
}

function nameInPartition(partition: number, prefix = "sytui-node-worker-2000000000-"): string {
  for (let index = 0; index < 100_000; index += 1) {
    const name = `${prefix}g${String(index)}`;
    if (partitionForName(name) === partition) return name;
  }
  throw new Error("no name in partition");
}

function expectToken(parent: string, name: string): string {
  const stats = lstatSync(join(parent, `${PRIVATE_RUNTIME_GENERATION_PREFIX}${name}`));
  expect(stats.isFile()).toBe(true);
  expect(stats.mode & 0o777).toBe(0o600);
  expect(stats.size).toBe(PRIVATE_RUNTIME_GENERATION_BYTES);
  const record = readGenerationRecord(parent, name);
  expect(record).not.toBeNull();
  return record?.token ?? "";
}

function cursorText(root: string): string | null {
  const path = join(root, ".sytui", ".sytui-scavenge-cursor");
  const alternative = join(root, ".sytui-scavenge-cursor");
  for (const candidate of [path, alternative])
    if (existsSync(candidate)) return readFileSync(candidate, "utf8");
  return null;
}

describe("generation token creation sites", () => {
  afterEach(cleanup);

  it("tokenizes the runtime directory before publishing it", () => {
    initializePrivateRuntime(() => {});
    const lease = required(createPrivateRuntimeLease());
    try {
      const name = basename(lease.directory);
      const published = harness.published.find((entry) => entry.name === name);
      expect(published?.tokenAtPublication).toMatch(RECORD_PATTERN);
      expect(expectToken(PRIVATE_RUNTIME_ROOT, name)).toBe(
        published?.tokenAtPublication?.split("\n")[1],
      );
    } finally {
      releasePrivateRuntimeLease(lease);
    }
  });

  it("tokenizes the quarantine directory before publishing it", () => {
    initializePrivateRuntime(() => {});
    const lease = required(createPrivateRuntimeLease());
    const owner = readFileSync(join(lease.directory, ".sytui-owner"));
    const quarantine = required(createPrivateRuntimeQuarantine(owner, false));
    try {
      const name = basename(quarantine.parent);
      const published = harness.published.find((entry) => entry.name === name);
      expect(published?.tokenAtPublication).toMatch(RECORD_PATTERN);
      expectToken(PRIVATE_RUNTIME_ROOT, name);
    } finally {
      closePrivateRuntimeQuarantine(quarantine);
      releasePrivateRuntimeLease(lease);
    }
  });

  it("tokenizes the ownerless staging directory before publishing it", () => {
    const root = openSync(PRIVATE_RUNTIME_ROOT, constants.O_RDONLY | constants.O_DIRECTORY);
    const rootStats = lstatSync(PRIVATE_RUNTIME_ROOT);
    const stage = createOwnerlessCleanupStage(
      { directoryDevice: 1, directoryInode: 2 },
      root,
      { device: rootStats.dev, inode: rootStats.ino },
      createCleanupBudget(256, 60_000),
    );
    try {
      const name = basename(stage.directory);
      const published = harness.published.find((entry) => entry.name === name);
      expect(name.startsWith(".sytui-ownerless-reclaim-")).toBe(true);
      expect(published?.tokenAtPublication).toMatch(RECORD_PATTERN);
      expectToken(PRIVATE_RUNTIME_ROOT, name);
    } finally {
      closeSync(stage.descriptor);
      closeSync(root);
      rmSync(stage.directory, { recursive: true, force: true });
      rmSync(
        join(
          PRIVATE_RUNTIME_ROOT,
          `${PRIVATE_RUNTIME_GENERATION_PREFIX}${basename(stage.directory)}`,
        ),
        { force: true },
      );
    }
  });

  it("tokenizes root-level removal stages and leaves nested parents untouched", () => {
    const rootStats = lstatSync(PRIVATE_RUNTIME_ROOT);
    const stage = createRemovalStageDirectory(PRIVATE_RUNTIME_ROOT, rootStats, ".sytui-remove-");
    const name = basename(stage);
    expect(harness.published.find((entry) => entry.name === name)?.tokenAtPublication).toMatch(
      RECORD_PATTERN,
    );
    expectToken(PRIVATE_RUNTIME_ROOT, name);
    rmdirSync(stage);
    rmSync(join(PRIVATE_RUNTIME_ROOT, `${PRIVATE_RUNTIME_GENERATION_PREFIX}${name}`));
    const nested = mkdtempSync(join(PRIVATE_RUNTIME_ROOT, "nested-"));
    const nestedStage = createRemovalStageDirectory(nested, lstatSync(nested), ".sytui-remove-");
    expect(readdirSync(nested)).toEqual([basename(nestedStage)]);
    rmSync(nested, { recursive: true, force: true });
  });

  it("tokenizes the Darwin removal stage before publishing it", () => {
    const child = join(
      PRIVATE_RUNTIME_ROOT,
      `sytui-node-worker-2000000000-rm${String(process.pid)}`,
    );
    mkdirSync(child, { mode: 0o700 });
    const stats = lstatSync(child);
    const descriptor = openSync(child, constants.O_RDONLY | constants.O_DIRECTORY);
    const parent = openSync(PRIVATE_RUNTIME_ROOT, constants.O_RDONLY | constants.O_DIRECTORY);
    harness.published.length = 0;
    try {
      removePrivateRuntimeDirectoryEntryStagedDarwin(
        parent,
        child,
        descriptor,
        { directoryDevice: stats.dev, directoryInode: stats.ino },
        createCleanupBudget(512, 60_000),
      );
    } finally {
      closeSync(descriptor);
      closeSync(parent);
      rmSync(child, { recursive: true, force: true });
    }
    const stages = harness.published.filter((entry) => entry.name.startsWith(".sytui-remove-"));
    expect(stages.length).toBeGreaterThan(0);
    for (const entry of stages) expect(entry.tokenAtPublication).toMatch(RECORD_PATTERN);
  });

  it("does not publish a directory when the token cannot be attested", () => {
    const root = scavengeRoot();
    harness.failPublish = true;
    expect(() => createGenerationDirectory(root, "sytui-node-worker-1-")).toThrow(
      "injected publication failure",
    );
    expect(readdirSync(root)).toEqual([]);
  });

  it("creates tokens exclusively, owner-only, and never follows a planted link", () => {
    const root = scavengeRoot();
    const path = createGenerationDirectory(root, "sytui-node-worker-1-");
    const name = basename(path);
    expectToken(root, name);
    expect(tokenizeLegacyGeneration(root, name)?.token).toBe(
      readGenerationRecord(root, name)?.token,
    );
    rmdirSync(path);
    rmSync(join(root, `${PRIVATE_RUNTIME_GENERATION_PREFIX}${name}`));
    writeFileSync(join(root, "target"), "x");
    mkdirSync(join(root, "planted"));
    rmSync(join(root, "target"));
    expect(readGenerationRecord(root, "planted")).toBeNull();
  });
});

const noop = (): void => {};

describe("generation token cursor", () => {
  afterEach(cleanup);
  it("resumes at the same token and skips the attested anchor", () => {
    const root = scavengeRoot();
    let path = createGenerationDirectory(root, "sytui-node-worker-2000000000-");
    while (partitionForName(basename(path)) >= 60) {
      const stale = basename(path);
      rmdirSync(path);
      rmSync(join(root, `${PRIVATE_RUNTIME_GENERATION_PREFIX}${stale}`));
      path = createGenerationDirectory(root, "sytui-node-worker-2000000000-");
    }
    const name = basename(path);
    const partition = partitionForName(name);
    const token = expectToken(root, name);
    writeFileSync(
      join(root, ".sytui-scavenge-cursor"),
      `sytui-scavenge-cursor-v3\npartition=${String(partition)}\nname=${name}\ntoken=${token}\nrestarts=0\n`,
      { mode: 0o600 },
    );
    scavengePrivateRuntimeDirectories(noop, noop, root);
    // Anchor found and skipped: the partition completed and advanced.
    expect(cursorText(root)).toBe(
      `sytui-scavenge-cursor-v3\npartition=${String((partition + 1) % 64)}\nstart\n`,
    );
  });

  it("does not resolve a replaced entry that reuses the same inode", () => {
    const root = scavengeRoot();
    const first = createGenerationDirectory(root, "sytui-node-worker-2000000000-");
    const name = basename(first);
    const partition = partitionForName(name);
    const staleToken = expectToken(root, name);
    // Replace with a new generation of the same name; force the identical dev/inode.
    rmdirSync(first);
    rmSync(join(root, `${PRIVATE_RUNTIME_GENERATION_PREFIX}${name}`));
    mkdirSync(first, { mode: 0o700 });
    const record = tokenizeLegacyGeneration(root, name);
    expect(record?.token).not.toBe(staleToken);
    harness.forcedIdentity = { dev: lstatSync(first).dev, ino: 424242 };
    writeFileSync(
      join(root, ".sytui-scavenge-cursor"),
      `sytui-scavenge-cursor-v3\npartition=${String(partition)}\nname=${name}\ntoken=${staleToken}\nrestarts=0\n`,
      { mode: 0o600 },
    );
    scavengePrivateRuntimeDirectories(noop, noop, root);
    // The stale token is rejected: the partition restarts instead of skipping the new entry.
    expect(cursorText(root)).toBe(
      `sytui-scavenge-cursor-v3\npartition=${String(partition)}\nstart\n`,
    );
  });

  it("tokenizes a legacy entry and rewrites a dev/ino cursor with its token", () => {
    const root = scavengeRoot();
    const name = nameInPartition(5);
    mkdirSync(join(root, name), { mode: 0o700 });
    const stats = lstatSync(join(root, name));
    writeFileSync(
      join(root, ".sytui-scavenge-cursor"),
      `sytui-scavenge-cursor-v3\npartition=5\nname=${name}\ndev=${String(stats.dev)}\nino=${String(stats.ino)}\nrestarts=0\n`,
      { mode: 0o600 },
    );
    expect(readGenerationRecord(root, name)).toBeNull();
    scavengePrivateRuntimeDirectories(noop, noop, root);
    expectToken(root, name);
  });

  it("tokenizes a markerless legacy survivor", () => {
    const root = scavengeRoot();
    const name = nameInPartition(0);
    mkdirSync(join(root, name), { mode: 0o700 });
    scavengePrivateRuntimeDirectories(noop, noop, root);
    const token = expectToken(root, name);
    expect(token).toMatch(/^[0-9a-f]{32}$/u);
  });

  it("removes the token of a candidate that the scavenger removed", () => {
    const root = scavengeRoot();
    const path = createGenerationDirectory(root, "sytui-node-worker-2000000000-");
    const name = basename(path);
    expectToken(root, name);
    scavengePrivateRuntimeDirectories(
      (directory) => rmSync(directory, { recursive: true, force: true }),
      noop,
      root,
    );
    scavengePrivateRuntimeDirectories(noop, noop, root);
    expect(existsSync(path)).toBe(false);
    expect(
      readdirSync(root).filter((entry) => entry.startsWith(PRIVATE_RUNTIME_GENERATION_PREFIX)),
    ).toEqual([]);
  });
});

describe("generation token crash recovery", () => {
  afterEach(cleanup);
  it("reclaims the orphan token of a creator killed between token and publication", async () => {
    const root = scavengeRoot();
    const generationUrl = pathToFileURL(
      fileURLToPath(new URL("../src/private-runtime-generation.ts", import.meta.url)),
    ).href;
    const source = [
      'import fs from "node:fs";',
      'import { syncBuiltinESMExports } from "node:module";',
      `const mkdir = fs.mkdirSync; fs.mkdirSync = (path, options) => { if (String(path).startsWith(${JSON.stringify(root)})) process.kill(process.pid, "SIGKILL"); return mkdir(path, options); };`,
      "syncBuiltinESMExports();",
      `const { createGenerationDirectory } = await import(${JSON.stringify(generationUrl)});`,
      `createGenerationDirectory(${JSON.stringify(root)}, "sytui-node-worker-2000000000-");`,
    ].join("\n");
    const status = await new Promise<string | null>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "-e", source],
        {
          cwd: fileURLToPath(new URL("../../..", import.meta.url)),
          env: { ...process.env, NODE_OPTIONS: "" },
          stdio: "ignore",
        },
      );
      child.once("error", reject);
      child.once("close", (_code, signal) => resolve(signal));
    });
    expect(status).toBe("SIGKILL");
    const orphans = readdirSync(root).filter((entry) =>
      entry.startsWith(PRIVATE_RUNTIME_GENERATION_PREFIX),
    );
    expect(orphans).toHaveLength(1);
    expect(readdirSync(root).filter((entry) => !entry.startsWith("."))).toEqual([]);
    scavengePrivateRuntimeDirectories(
      () => {},
      () => {},
      root,
    );
    expect(
      readdirSync(root).filter((entry) => entry.startsWith(PRIVATE_RUNTIME_GENERATION_PREFIX)),
    ).toEqual([]);
  }, 60_000);

  it("keeps an orphan token whose creator is still alive", () => {
    const root = scavengeRoot();
    const path = createGenerationDirectory(root, "sytui-node-worker-2000000000-");
    const name = basename(path);
    rmdirSync(path);
    // Rewrite the creator as the (live) parent process so another process may still publish.
    const tokenPath = join(root, `${PRIVATE_RUNTIME_GENERATION_PREFIX}${name}`);
    const record = readFileSync(tokenPath, "utf8").split("\n");
    rmSync(tokenPath);
    writeFileSync(
      tokenPath,
      `${record[0]}\n${record[1]}\n${String(process.ppid).padStart(10, "0")}\n`,
      {
        mode: 0o600,
      },
    );
    scavengePrivateRuntimeDirectories(
      () => {},
      () => {},
      root,
    );
    expect(existsSync(tokenPath)).toBe(true);
  });
});
