import { BORDER_CLASS_NAME, PAGE_CLASS_NAME } from "../jsx/class-names.ts";
import { withComponentTheme } from "./default-compiler.ts";
import { tailwindSource, type TailwindCompilerOptions } from "./compiler.ts";
import { officialCompiler } from "./official.ts";
import { treeOf, wireOf } from "./rule-tree.ts";
import type { TailwindSnapshot } from "./snapshot.ts";

/** The `tailwind` option of `run`, whose compiled stylesheet a snapshot freezes. */
type SnapshotOptions = Omit<TailwindCompilerOptions, "snapshot">;

/**
 * The key a snapshot for `options` carries. A host compares it with a stored snapshot's `key` (or
 * names the file after it) to learn whether the precompiled sheet still matches its theme.
 */
export function tailwindSnapshotKey(options: SnapshotOptions = {}): string {
  return tailwindSource(withComponentTheme(options)).key;
}

/**
 * Compiles the official stylesheet of `classes` (class strings; whitespace separates tokens) for
 * the same `tailwind` options `run` takes, at build time. Pass the result back as
 * `tailwind.snapshot` to start without loading Tailwind on the main thread.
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
  return { format: 1, key, candidates, css, tree: wireOf(treeOf(css)) };
}
