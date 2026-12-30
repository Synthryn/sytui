import type { State } from "./trace.ts";

/** A row's accessible name is all its text, so the label of a remove button in it is part of it. */
const bare = (name: string): string => name.replace(/^(alpha|bravo|charlie|delta|echo)x$/u, "$1");
const nameIn = (focus: string): string =>
  focus === "none" ? "none" : bare(focus.slice(focus.indexOf("|") + 1));

/** What is compared, with differences of naming removed on both sides. */
const FIELDS: Readonly<Record<string, (state: State) => unknown>> = {
  // Keys that reach a terminal app in one read give one change event: keep the last of a run.
  log: (s) =>
    s.log.filter(
      (entry, index) =>
        !(
          /^(v|input|change|text):/u.test(entry) &&
          s.log[index + 1]?.split(":")[0] === entry.split(":")[0]
        ),
    ),
  focus: (s) => nameIn(s.focus),
  // Selected, checked and pressed: the roles differ, the state is one.
  on: (s) => [...new Set([...s.sel, ...s.chk].map(bare))].toSorted(),
  err: (s) => s.err ?? [],
  exp: (s) => s.exp.toSorted(),
  val: (s) => s.val.map((value) => value.slice(value.indexOf("=") + 1)),
};

function differing(reference: State, ours: State, mount: boolean): string[] {
  return Object.entries(FIELDS)
    .filter(([key, read]) => {
      // Something has focus from the start, which in a browser nothing has.
      if (key === "focus" && mount) return false;
      return JSON.stringify(read(reference)) !== JSON.stringify(read(ours));
    })
    .map(([key]) => key);
}

/**
 * The steps after which SyTUI differs from the reference, as `#index step: fields`. A state that
 * stays different only because an earlier step left it so is not listed again.
 */
export function divergences(reference: readonly State[], ours: readonly State[]): string[] {
  const found: string[] = [];
  let carried: Readonly<Record<string, string>> = {};
  reference.forEach((expected, index) => {
    const actual = ours[index];
    if (actual === undefined) {
      found.push(`#${String(index)} ${expected.step}: missing`);
      return;
    }
    const fields = differing(expected, actual, index === 0);
    const values = Object.fromEntries(
      fields.map((key) => [key, JSON.stringify([FIELDS[key]?.(expected), FIELDS[key]?.(actual)])]),
    );
    const old = fields.every((key) => key !== "log" && carried[key] === values[key]);
    carried = values;
    if (!old) found.push(`#${String(index)} ${expected.step}: ${fields.join(", ")}`);
  });
  return found;
}
