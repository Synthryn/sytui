import { BORDER_CLASS_NAME, PAGE_CLASS_NAME } from "../jsx/class-names.ts";
import { createTailwindCompiler, type TailwindCompilerOptions } from "./compiler.ts";
import { encodeProgramRecord } from "./contract.ts";
import { withComponentTheme } from "./default-compiler.ts";
import { officialCompiler } from "./official.ts";
import { sytuiRelease, type PreparedTable } from "./prepared-table.ts";
import { treeOf, wireOf } from "./rule-tree.ts";
import type { TailwindSnapshot } from "./snapshot.ts";
import { tailwindSource } from "./source.ts";

/** The `tailwind` option of `run`, whose compiled stylesheet a snapshot freezes. */
type SnapshotOptions = Omit<TailwindCompilerOptions, "snapshot">;

/**
 * The key a snapshot for `options` carries. A host compares it with a stored snapshot's `key` (or
 * names the file after it) to learn whether the precompiled sheet still matches its theme.
 */
export function tailwindSnapshotKey(options: SnapshotOptions = {}): string {
  return tailwindSource(withComponentTheme(options)).key;
}

/** The records of every token of `snapshot` that has some, encoded as a start would. */
async function preparedTable(
  options: SnapshotOptions,
  snapshot: TailwindSnapshot,
): Promise<PreparedTable> {
  const { snapshotFile: _, ...own } = options;
  const compiler = await createTailwindCompiler({ ...withComponentTheme(own), snapshot });
  const classes = snapshot.candidates.flatMap((token) => {
    const { records, unsupported } = compiler.compileClasses(token);
    if (records.length === 0 || unsupported.length > 0) return [];
    const packets = records.map((record) =>
      Buffer.from(encodeProgramRecord(record)).toString("base64"),
    );
    return [[token, packets] as const];
  });
  return { sytui: sytuiRelease(), classes: Object.fromEntries(classes) };
}

/**
 * Compiles the official stylesheet of `classes` (class strings; whitespace separates tokens) for
 * the same `tailwind` options `run` takes, at build time, with the style records of those
 * classes. Pass the result back as `tailwind.snapshot` to start without loading Tailwind on the
 * main thread.
 */
export async function compileTailwindSnapshot(
  options: SnapshotOptions,
  classes: readonly string[],
): Promise<TailwindSnapshot> {
  const { source, key } = tailwindSource(withComponentTheme(options));
  // The classes `preflight` adds: no application source spells them, so no scan of it finds them.
  const all = [PAGE_CLASS_NAME, BORDER_CLASS_NAME, ...classes];
  const candidates = [...new Set(all.flatMap((entry) => entry.split(/\s+/u)))].filter(
    (token) => token !== "",
  );
  const official = await officialCompiler(source);
  const css = official.build(candidates);
  const snapshot: TailwindSnapshot = {
    format: 1,
    key,
    candidates,
    css,
    tree: wireOf(treeOf(css)),
  };
  return { ...snapshot, table: await preparedTable(options, snapshot) };
}
