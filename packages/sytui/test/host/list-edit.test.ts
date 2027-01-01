import { describe, expect, it } from "vitest";

import { recordArrayPatch } from "../../src/runtime/array-patch.ts";
import {
  editedList,
  keptRuns,
  listEdit,
  revisionEdit,
  type ListEdit,
} from "../../src/runtime/list-edit.ts";

interface Item {
  readonly id: string;
}

const item = (id: string): Item => Object.freeze({ id });
const items = (count: number): readonly Item[] =>
  Array.from({ length: count }, (_, at) => item(`n${at}`));

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

/** `base` after a few entries were put in, taken out, replaced or moved to another place. */
function changed(base: readonly Item[], next: () => number, step: number): readonly Item[] {
  const copy = [...base];
  for (let edit = 0; edit < 1 + Math.floor(next() * 4); edit += 1) {
    const at = Math.floor(next() * (copy.length + 1));
    const fresh = item(`s${step}-${edit}`);
    const operations = [
      () => copy.splice(at, 0, fresh, item(`${fresh.id}+`)),
      () => copy.splice(at, 2),
      () => copy.splice(at, 1, fresh),
      () => copy.splice(Math.floor(next() * copy.length), 0, ...copy.splice(at, 1)),
    ];
    operations[Math.floor(next() * operations.length)]?.();
  }
  return copy;
}

/** `next` as the edit from `base` explains it: everything but the fresh entries comes from `base`. */
const explained = (next: readonly Item[], base: readonly Item[], edit: ListEdit) =>
  editedList(
    base,
    edit,
    edit.fresh.flatMap((position) => next[position] ?? []),
  );

const keptBetween = (next: readonly Item[], base: readonly Item[]) => {
  const edit = listEdit(next, base);
  return edit && [...keptRuns(edit, next.length)];
};

/**
 * Lists that lead from one to the next, each with what the edit from the last one, and sometimes
 * from the one before, makes of that. Small lists may share too little, which is no edit.
 */
function randomSteps(count: number) {
  const next = random(5);
  let before = items(60);
  let older = before;
  return Array.from({ length: count }, (_, step) => {
    const after = changed(before, next, step);
    const edit = listEdit(after, before);
    if (edit !== undefined && step % 3 !== 0) {
      recordArrayPatch(after, before, edit.fresh, [], edit.gone);
    }
    const found = [
      { base: before, edit },
      ...(step % 3 === 2 ? [{ base: older, edit: listEdit(after, older) }] : []),
    ].flatMap((from) =>
      from.edit === undefined
        ? []
        : [{ after, explanation: explained(after, from.base, from.edit) }],
    );
    older = before;
    before = after;
    return found;
  }).flat();
}

describe("listEdit", () => {
  it("explains random edits, compared, recorded, and through skipped recorded steps", () => {
    const steps = randomSteps(3_000);
    expect(steps.map(({ explanation }) => explanation)).toEqual(steps.map(({ after }) => after));
    expect(steps.length).toBeGreaterThan(3_500);
  });

  it("names the runs both lists keep", () => {
    const base = items(9);
    const next = base.toSpliced(6, 1).toSpliced(2, 0, item("x"), item("y"));
    expect(keptBetween(next, base)).toEqual([
      { base: 0, next: 0, count: 2 },
      { base: 2, next: 4, count: 4 },
      { base: 7, next: 8, count: 2 },
    ]);
  });

  it("names only what an insertion and a removal far apart changed", () => {
    const base = items(5_000);
    const next = base
      .toSpliced(4_000, 1, item("x"))
      .toSpliced(20, 2)
      .toSpliced(4_990, 0, item("y"));
    expect(listEdit(next, base)).toEqual({ gone: [20, 21, 4_000], fresh: [3_998, 4_990] });
  });

  it("gives up on lists that share too little", () => {
    expect(listEdit(items(3_000), items(3_000))).toBeUndefined();
  });

  it("counts a moved entry as the same only when asked to", () => {
    const base = items(6);
    const next = [...base.slice(1), item("end")];
    const run = { start: 2, count: 2, columns: 0, rows: 1 };
    recordArrayPatch(next, base, [5], [run], [0]);
    expect(listEdit(next, base, true)).toEqual({ gone: [0], fresh: [5] });
    expect(listEdit(next, base)).toEqual({ gone: [0, 3, 4], fresh: [2, 3, 5] });
  });
});

describe("revisionEdit", () => {
  it("names the entries a revision puts in, in the order of the later list", () => {
    const base = ["a", "b", "c", "d", "e"];
    const { edit, entries } = revisionEdit(base.length, {
      replaced: new Map([
        [3, "D"],
        [0, "A"],
      ]),
      removed: [1],
      added: ["f"],
    });
    expect(edit).toEqual({ gone: [0, 1, 3], fresh: [0, 2, 4] });
    expect(editedList(base, edit, entries)).toEqual(["A", "c", "D", "e", "f"]);
  });
});
