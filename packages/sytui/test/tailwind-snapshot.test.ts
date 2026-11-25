import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTailwindCompiler } from "../src/tailwind/compiler.js";
import { compileTailwindSnapshot, tailwindSnapshotKey } from "../src/tailwind/snapshot-compile.js";
import { parseTailwindSnapshot } from "../src/tailwind/snapshot.js";
import { withComponentTheme } from "../src/tailwind/default-compiler.js";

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
  live.prime(covered); // rule order is a property of the cumulative sheet
  return { snapshot, warm, live };
}

/** Records without their allocation-order ids, which depend on what each compiler saw first. */
function shaped(compiler: Awaited<ReturnType<typeof createTailwindCompiler>>, source: string) {
  return compiler.compileClasses(source).records.map((record) => ({ ...record, programId: 0 }));
}

describe("precompiled Tailwind snapshot", () => {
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

  it("compiles a class outside the snapshot on the worker and keeps the covered ones", async () => {
    const { warm, live } = await pair();
    const [first = ""] = covered;
    expect(shaped(warm, outside)).toEqual(shaped(live, outside));
    expect(warm.stats.builds).toBe(1);
    expect(shaped(warm, first)).toEqual(shaped(live, first));
    expect(shaped(warm, outside)).toEqual(shaped(live, outside));
  });

  it("keeps the precompiled classes when a spare worker replaces the compiler", async () => {
    const snapshot = await compileTailwindSnapshot(options, covered);
    const warm = await createTailwindCompiler({
      ...withComponentTheme(options),
      snapshot,
      maxCandidates: 1,
    });
    for (let step = 1; step <= 12; step += 1) {
      warm.compileClasses(`m-${step}`);
      await new Promise((resolve) => setImmediate(resolve));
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

  /** One start: compiles `source`, lets the save timer run, and returns the compiler. */
  async function start(source: string) {
    const compiler = await createTailwindCompiler({ ...tailwind, snapshotFile: file });
    const records = shaped(compiler, source);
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
    expect(shaped(second.compiler, outside).length).toBeGreaterThan(0);
    expect(second.compiler.stats.builds).toBe(1);
  });

  it("learns the classes a later run adds and keeps the earlier ones", async () => {
    const [source = ""] = covered;
    await start(source);
    await start(outside);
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
