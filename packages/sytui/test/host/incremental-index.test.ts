import { describe, expect, it } from "vitest";
import { incrementalIndex, positionIndex } from "../../src/runtime/incremental-index.ts";
import { recordArrayPatch } from "../../src/runtime/array-patch.ts";

interface Item {
  readonly id: string;
  readonly tag: number;
}

const record = (id: string, tag = 0): Item => Object.freeze({ id, tag });

function naive(items: readonly Item[], firstWins: boolean): Map<string, Item> {
  const map = new Map<string, Item>();
  for (const item of items) if (!firstWins || !map.has(item.id)) map.set(item.id, item);
  return map;
}

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

function edited(item: Item, at: number): Item {
  if (at >= 10) return record(item.id, 1);
  return at === 5 ? record("renamed") : item;
}

const itemAt = (items: readonly Item[], position: number) => items[position];

const INDEXES = [
  [
    "incrementalIndex",
    (firstWins: boolean) =>
      incrementalIndex(
        (item: Item) => item.id,
        (item) => item,
        firstWins,
      ),
  ],
  ["positionIndex", (firstWins: boolean) => positionIndex(itemAt, (item) => item.id, firstWins)],
] as const;

describe.each(INDEXES)("%s", (_, indexOf) => {
  for (const firstWins of [true, false]) {
    // Some ids repeat with the shared ones, so the duplicate rule is exercised as well.
    it.each([
      ["shared", (pick: number, _commit: number) => `n${Math.floor(pick * 60)}`],
      ["unique", (pick: number, commit: number) => `c${commit}-${pick}`],
    ])(
      `matches a fresh index through random commits with %s ids (firstWins ${String(firstWins)})`,
      (_kind, idOf) => {
        const index = indexOf(firstWins);
        const next = random(7);
        let items: Item[] = Array.from({ length: 40 }, (_item, at) => record(`n${at}`));
        const seen: Item[][] = [];
        for (let commit = 0; commit < 400; commit += 1) {
          const copy = [...items];
          const edits = 1 + Math.floor(next() * 3);
          for (let edit = 0; edit < edits; edit += 1) {
            const at = Math.floor(next() * (copy.length + 1));
            const id = idOf(next(), commit);
            const operations = [
              () => copy.splice(at, 0, record(id, commit)),
              () => copy.splice(at, 1),
              () => copy.splice(at, 1, record(id, commit)),
            ];
            operations[Math.floor(next() * 3)]?.call(copy);
          }
          items = copy;
          seen.push(items);
          expect(new Map(index(items))).toEqual(naive(items, firstWins));
          for (const older of seen.slice(-4, -1)) {
            expect(new Map(index(older))).toEqual(naive(older, firstWins));
          }
        }
      },
    );
  }

  it("derives the index of a recorded patch from its moved and replaced positions", () => {
    const index = indexOf(true);
    const base = Array.from({ length: 100 }, (_item, at) => record(`n${at}`));
    index(base);
    // Every record from 10 on moved (a new record under the same id), 5 changed its id.
    const next = base.map(edited);
    recordArrayPatch(next, base, [5], [{ start: 10, count: 90, columns: 0, rows: 1 }]);
    const found = index(next);
    expect(new Map(found)).toEqual(naive(next, true));
    expect(found.get("n20")).toBe(next[20]);
    expect(found.has("n5")).toBe(false);
    expect(found.get("renamed")).toBe(next[5]);
    expect(index(base).get("n20")).toBe(base[20]);
  });
});

describe("positionIndex", () => {
  it("reads no key of the records that only moved", () => {
    let read = 0;
    const index = positionIndex(
      itemAt,
      (item) => {
        read += 1;
        return item.id;
      },
      true,
    );
    const base = Array.from({ length: 100 }, (_item, at) => record(`n${at}`));
    index(base);
    read = 0;
    const next = base.map(edited);
    recordArrayPatch(next, base, [5], [{ start: 10, count: 90, columns: 0, rows: 1 }]);
    expect(index(next).get("n99")).toBe(next[99]);
    expect(read).toBe(2);
  });
});

describe("incrementalIndex", () => {
  it("returns the same map for the same array and sees an appended tail", () => {
    const index = incrementalIndex(
      (item: Item) => item.id,
      (item) => item,
      true,
    );
    const first = [record("a"), record("b")];
    expect(index(first)).toBe(index(first));
    const appended = [...first, record("c")];
    expect(index(appended).get("c")).toBe(appended[2]);
    expect(index(first).has("c")).toBe(false);
  });

  it("takes the replacement's entry when a record is replaced", () => {
    const index = incrementalIndex(
      (item: Item) => item.id,
      (item) => item.tag,
      true,
    );
    const keep = record("a", 1);
    const before = [keep, record("b", 2), record("c", 3)];
    expect(index(before).get("b")).toBe(2);
    const after = [keep, record("b", 9), record("c", 3)];
    expect(index(after).get("b")).toBe(9);
  });
});
