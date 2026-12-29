import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runExitSaves } from "../src/core/exit-saves.js";
import { createTailwindCompiler } from "../src/tailwind/compiler.js";
import { compileTailwindSnapshot, tailwindSnapshotKey } from "../src/tailwind/snapshot-compile.js";
import { parseTailwindSnapshot } from "../src/tailwind/snapshot.js";
import { withComponentTheme } from "../src/tailwind/default-compiler.js";
import { lazyWorkerOfficial } from "../src/tailwind/official.js";

const theme = "@theme { --color-brand: #09f; }";
const options = { theme };
const covered = ["p-2 text-brand hover:bg-brand", "flex group not-a-class"];
const outside = "mt-3 border-brand";

/** A compiler on the snapshot and a live one on the same configuration. */
async function pair(snapshotOptions = options) {
  const snapshot = await compileTailwindSnapshot(snapshotOptions, covered);
  const tailwind = withComponentTheme(options);
  const warm = await createTailwindCompiler({ ...tailwind, snapshot });
  const live = await createTailwindCompiler(tailwind);
  live.prime(snapshot.candidates); // rule order is a property of the cumulative sheet
  return { snapshot, warm, live };
}

/** Resolves when the compiler next reports that a background build changed its answers. */
function nextChange(compiler: Awaited<ReturnType<typeof createTailwindCompiler>>): Promise<void> {
  return new Promise((resolve) => {
    const off = compiler.onChange(() => {
      off();
      resolve();
    });
  });
}

/** Resolves a class outside the snapshot: the call answers at once, the worker's answer follows. */
async function resolved(
  compiler: Awaited<ReturnType<typeof createTailwindCompiler>>,
  source: string,
) {
  const changed = nextChange(compiler);
  const early = compiler.compileClasses(source);
  await changed;
  return { early, records: shaped(compiler, source) };
}

/** Records without their allocation-order ids, which depend on what each compiler saw first. */
function shaped(compiler: Awaited<ReturnType<typeof createTailwindCompiler>>, source: string) {
  return compiler.compileClasses(source).records.map((record) => ({ ...record, programId: 0 }));
}

/** A compiler module as a quoted path, for a script run in a child process. */
const module = (name: string) =>
  JSON.stringify(fileURLToPath(new URL(`../src/tailwind/${name}.ts`, import.meta.url)));

/** Counts the worker threads started while `run` is pending, after a few idle turns of the loop. */
async function workersDuring<T>(run: () => Promise<T>): Promise<{ result: T; workers: number }> {
  let workers = 0;
  const count = () => void (workers += 1);
  subscribe("worker_threads", count);
  try {
    const result = await run();
    for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    return { result, workers };
  } finally {
    unsubscribe("worker_threads", count);
  }
}

describe("precompiled Tailwind snapshot", () => {
  it("holds the classes preflight adds, which no scan of an application finds", async () => {
    const { candidates } = await compileTailwindSnapshot(options, covered);
    expect(candidates).toEqual(
      expect.arrayContaining(["bg-background", "text-foreground", "border-border"]),
    );
  });

  it("lets a process with nothing left to do exit after the worker built a missed class", async ({
    signal,
  }) => {
    const script = `
      const { createTailwindCompiler } = await import(${module("compiler")});
      const { compileTailwindSnapshot } = await import(${module("snapshot-compile")});
      const { withComponentTheme } = await import(${module("default-compiler")});
      const snapshot = await compileTailwindSnapshot({}, ["p-2"]);
      const compiler = await createTailwindCompiler({ ...withComponentTheme(), snapshot });
      const waiting = setInterval(() => {}, 1000);
      await new Promise((resolve) => {
        compiler.onChange(resolve);
        compiler.compileClasses("mt-3");
      });
      clearInterval(waiting);
      process.stdout.write(String(compiler.compileClasses("mt-3").records.length > 0));
    `;
    const child = await promisify(execFile)(
      process.execPath,
      ["--no-warnings", "--input-type=module", "-e", script],
      { signal },
    );
    expect(child.stdout).toBe("true");
  });

  it("starts no worker thread while the snapshot covers every class", async () => {
    const snapshot = await compileTailwindSnapshot(options, covered);
    const { workers } = await workersDuring(async () => {
      const warm = await createTailwindCompiler({ ...withComponentTheme(options), snapshot });
      for (const source of covered) warm.compileClasses(source);
      return warm;
    });
    expect(workers).toBe(0);
  });

  it("starts the worker thread on the first class the snapshot lacks and styles it", async () => {
    const { warm, live } = await pair();
    const [first = ""] = covered;
    const idle = await workersDuring(() => Promise.resolve(shaped(warm, first)));
    expect(idle.workers).toBe(0);
    const miss = await workersDuring(() => resolved(warm, outside));
    expect(miss.workers).toBe(1);
    expect(miss.result.records).toEqual(shaped(live, outside));
  });

  it("settles a first build that a close interrupts, without starting a worker thread", async () => {
    const official = lazyWorkerOfficial('@import "tailwindcss";');
    const { result, workers } = await workersDuring(async () => {
      const build = official.buildAsync(["mt-3"]);
      official.close();
      return build.then(
        () => "built",
        (error: unknown) => String(error),
      );
    });
    expect({ result, workers }).toEqual({
      result: "Error: the Tailwind compiler was closed",
      workers: 0,
    });
  });

  it("serves covered classes with the live records and no official build", async () => {
    const { warm, live } = await pair();
    for (const source of covered) {
      expect(shaped(warm, source)).toEqual(shaped(live, source));
      expect(warm.compileClasses(source).unknown).toEqual(live.compileClasses(source).unknown);
    }
    expect(warm.stats.builds).toBe(0);
    expect(warm.compileClasses("not-a-class").unknown).toEqual(["not-a-class"]);
  });

  it("serves the same records from the stored rule tree as from parsing the sheet", async () => {
    const { snapshot, warm } = await pair();
    expect(snapshot.tree?.length).toBeGreaterThan(0);
    const { format, key, candidates, css } = snapshot;
    const parsed = await createTailwindCompiler({
      ...withComponentTheme(options),
      snapshot: { format, key, candidates, css },
    });
    for (const source of covered) expect(shaped(warm, source)).toEqual(shaped(parsed, source));
    expect(parsed.stats.builds).toBe(0);
  });

  it("parses the sheet when the stored rule tree is damaged", async () => {
    const { snapshot, live } = await pair();
    const damaged = await createTailwindCompiler({
      ...withComponentTheme(options),
      snapshot: { ...snapshot, tree: [{ type: "rule", selector: 7 }] },
    });
    for (const source of covered) expect(shaped(damaged, source)).toEqual(shaped(live, source));
    expect(damaged.stats.builds).toBe(0);
  });

  it("answers a class outside the snapshot at once without it, then compiles it on the worker", async () => {
    const { warm, live } = await pair();
    const [first = ""] = covered;
    const { early, records } = await resolved(warm, outside);
    expect(early.records).toEqual([]);
    expect(early.unknown).toEqual([]);
    expect(records).toEqual(shaped(live, outside));
    expect(warm.stats.builds).toBe(1);
    expect(shaped(warm, first)).toEqual(shaped(live, first));
    expect(shaped(warm, outside)).toEqual(shaped(live, outside));
  });

  it("builds the classes that arrive during a build in one follow-up build", async () => {
    const { warm, live } = await pair();
    const changed = nextChange(warm);
    warm.compileClasses("mt-3");
    warm.compileClasses("mb-3 not-a-utility");
    await changed;
    await nextChange(warm);
    expect(warm.stats.builds).toBe(2);
    expect(shaped(warm, "mt-3 mb-3")).toEqual(shaped(live, "mt-3 mb-3"));
    expect(warm.compileClasses("not-a-utility").unknown).toEqual(["not-a-utility"]);
  });

  it("warns once, naming a class the snapshot lacked", async () => {
    const log = join(mkdtempSync(join(tmpdir(), "sytui-uncompiled-")), "log.jsonl");
    vi.stubEnv("SYTUI_LOG", `warn,file=${log}`);
    try {
      const { warm } = await pair();
      await resolved(warm, "mt-3");
      const lines = readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.includes("uncompiled-class"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("mt-3");
    } finally {
      vi.unstubAllEnvs();
      rmSync(join(log, ".."), { recursive: true, force: true });
    }
  });

  it("keeps the precompiled classes when a spare worker replaces the compiler", async () => {
    const snapshot = await compileTailwindSnapshot(options, covered);
    const warm = await createTailwindCompiler({
      ...withComponentTheme(options),
      snapshot,
      maxCandidates: 1,
    });
    for (let step = 1; step <= 12; step += 1) {
      await resolved(warm, `m-${step}`);
    }
    expect(warm.stats.builds).toBe(12);
    expect(warm.css).toContain(".text-brand");
    expect(warm.compileClasses("text-brand hover:bg-brand").unknown).toEqual([]);
  });

  it("ignores a snapshot of another theme and compiles live", async () => {
    const stale = await compileTailwindSnapshot(
      { theme: "@theme { --color-brand: #f00; }" },
      covered,
    );
    const compiler = await createTailwindCompiler({
      ...withComponentTheme(options),
      snapshot: stale,
    });
    const value = compiler.compileClasses("text-brand").records[0]?.customPropertyDefaults;
    expect(JSON.stringify(value)).toContain("#09f");
    expect(compiler.stats.builds).toBe(1);
  });

  it("keys the sheet by its theme and survives a JSON round trip", async () => {
    const snapshot = await compileTailwindSnapshot(options, covered);
    expect(snapshot.key).toBe(tailwindSnapshotKey(options));
    expect(tailwindSnapshotKey({ theme: "@theme { --color-brand: #f00; }" })).not.toBe(
      snapshot.key,
    );
    expect(parseTailwindSnapshot(JSON.stringify(snapshot))).toEqual(snapshot);
    expect(() => parseTailwindSnapshot('{"format":2}')).toThrow("not a Tailwind snapshot");
  });
});

describe("snapshot file kept by the compiler", () => {
  let root = "";
  let file = "";
  const tailwind = { ...withComponentTheme(options), maxCandidates: 64 };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    root = mkdtempSync(join(tmpdir(), "sytui-snapshot-file-"));
    mkdirSync(join(root, "cache"), { mode: 0o700 });
    file = join(root, "cache", "tailwind.json");
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });

  /** One start: compiles `source` (waiting for the worker when `background`), lets the save timer run. */
  async function start(source: string, background = false) {
    const compiler = await createTailwindCompiler({ ...tailwind, snapshotFile: file });
    const changed = background ? nextChange(compiler) : undefined;
    const records = shaped(compiler, source);
    await changed;
    vi.advanceTimersByTime(1000);
    return { compiler, records };
  }

  it("saves what a run compiled and serves it to the next start without a build", async () => {
    const [source = ""] = covered;
    const first = await start(source);
    expect(first.compiler.stats.builds).toBe(1);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    const second = await start(source);
    expect(second.compiler.stats.builds).toBe(0);
    expect(second.records).toEqual(first.records);
    expect((await resolved(second.compiler, outside)).records.length).toBeGreaterThan(0);
    expect(second.compiler.stats.builds).toBe(1);
  });

  it("saves what is still waiting when the app closes before the quiet moment", async () => {
    const [source = ""] = covered;
    const compiler = await createTailwindCompiler({ ...tailwind, snapshotFile: file });
    shaped(compiler, source);
    runExitSaves();
    expect((await start(source)).compiler.stats.builds).toBe(0);
  });

  it("learns the classes a later run adds and keeps the earlier ones", async () => {
    const [source = ""] = covered;
    await start(source);
    await start(outside, true);
    const third = await start(source);
    expect(third.compiler.stats.builds).toBe(0);
    expect(shaped(third.compiler, outside).length).toBeGreaterThan(0);
    expect(third.compiler.stats.builds).toBe(0);
  });

  it("ignores a file other users could have written and a file of another theme", async () => {
    const [source = ""] = covered;
    await start(source);
    chmodSync(file, 0o666);
    expect((await start(source)).compiler.stats.builds).toBe(1);
    chmodSync(file, 0o600);
    const other = await createTailwindCompiler({
      ...withComponentTheme({ theme: "@theme { --color-brand: #f00; }" }),
      snapshotFile: file,
    });
    other.compileClasses(source);
    expect(other.stats.builds).toBe(1);
  });
});
