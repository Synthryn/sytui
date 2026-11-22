import { describe, expect, it } from "vitest";
import { incrementalIndex } from "../../src/host/incremental-index.ts";

interface Record {
  readonly id: string;
  readonly tag: number;
}

const record = (id: string, tag = 0): Record => Object.freeze({ id, tag });

function naive(items: readonly Record[], firstWins: boolean): Map<string, Record> {
  const map = new Map<string, Record>();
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

describe("incrementalIndex", () => {
  for (const firstWins of [true, false]) {
    it(`matches a fresh index through random commits (firstWins ${String(firstWins)})`, () => {
      const index = incrementalIndex(
        (item: Record) => item.id,
        (item) => item,
        firstWins,
      );
      const next = random(7);
      let items: Record[] = Array.from({ length: 40 }, (_, at) => record(`n${at}`));
      const seen: Record[][] = [];
      for (let commit = 0; commit < 400; commit += 1) {
        const copy = [...items];
        const edits = 1 + Math.floor(next() * 3);
        for (let edit = 0; edit < edits; edit += 1) {
          const at = Math.floor(next() * (copy.length + 1));
          const id = `n${Math.floor(next() * 60)}`;
          // Some ids repeat, so the duplicate rule is exercised as well.
          const operations = [
            () => copy.splice(at, 0, record(id, commit)),
            () => copy.splice(at, 1),
            () => copy.splice(at, 1, record(id, commit)),
          ];
          operations[Math.floor(next() * 3)]?.call(copy);
        }
        items = copy;
        seen.push(items);
        expect([...index(items)]).toEqual([...naive(items, firstWins)]);
        // An earlier array still indexes as itself after its map moved on.
        for (const older of seen.slice(-4, -1)) {
          expect([...index(older)]).toEqual([...naive(older, firstWins)]);
        }
      }
    });
  }

  it("returns the same map for the same array and sees an appended tail", () => {
    const index = incrementalIndex(
      (item: Record) => item.id,
      (item) => item,
      true,
    );
    const first = [record("a"), record("b")];
    expect(index(first)).toBe(index(first));
    const appended = [...first, record("c")];
    expect(index(appended).get("c")).toBe(appended[2]);
    expect(index(first).has("c")).toBe(false);
  });

  it("drops the entry of a removed record and takes the replacement's", () => {
    const index = incrementalIndex(
      (item: Record) => item.id,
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
