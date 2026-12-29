import knownFailures from "./data/known-failures.json" with { type: "json" };

export type Suite = keyof typeof knownFailures;

export interface Verdict {
  readonly id: string;
  readonly feature: string;
  readonly pass: boolean;
}

// The stored cases in data/ carry what Chrome 159 drew with Tailwind 4.3.5 on an 8 x 16 px cell
// (one rem is two columns by one row), so no browser is needed here.

/** `[column, row, width, height]` in cells. */
export type Box = readonly number[];

export const boxOf = (
  rect: { column: number; row: number; width: number; height: number } | null | undefined,
): Box | null => (rect ? [rect.column, rect.row, rect.width, rect.height] : null);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const sameNumbers = (left: readonly number[], right: readonly number[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

/** Prints the suite's pass table by feature. */
function passTable(suite: Suite, verdicts: readonly Verdict[]): void {
  const features = new Map<string, [number, number]>();
  for (const { feature, pass } of verdicts) {
    const [passed, cases] = features.get(feature) ?? [0, 0];
    features.set(feature, [passed + Number(pass), cases + 1]);
  }
  const passed = verdicts.filter(({ pass }) => pass).length;
  const rows = [...features, ["all", [passed, verdicts.length]] as const].map(
    ([feature, [ok, cases]]) =>
      `  ${String(ok).padStart(4)} of ${String(cases).padEnd(4)} ${feature}`,
  );
  process.stdout.write(`\nChrome comparison, ${suite}\n${rows.join("\n")}\n`);
}

/**
 * The failing cases and the stored list of them. A test expects the two to be equal: a new failure
 * is a step away from the browser, and a case that now passes leaves the list.
 */
export function judge(
  suite: Suite,
  verdicts: readonly Verdict[],
): { readonly failing: readonly string[]; readonly known: readonly string[] } {
  passTable(suite, verdicts);
  const failing = verdicts.filter(({ pass }) => !pass).map(({ id }) => id);
  return { failing: failing.toSorted(), known: [...knownFailures[suite]].toSorted() };
}

/**
 * A case that throws counts as failed, except when the machine was too busy to start a session:
 * that says nothing about the case, so the test stops with it.
 */
export function failedCase(id: string, feature: string, error: unknown): Verdict {
  const cause = error instanceof Error ? `${error.message} ${String(error.cause)}` : "";
  if (cause.includes("did not start within")) throw error;
  return { id, feature, pass: false };
}
