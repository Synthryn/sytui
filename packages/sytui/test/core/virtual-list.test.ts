import { describe, expect, it } from "vitest";

import { type ContractResult } from "../../src/spec/index.ts";

import {
  MAX_VIRTUAL_LIST_MATERIALIZED_ROWS,
  VirtualList,
  type VirtualListDataSource,
  type VirtualListWindow,
} from "../../src/core/virtual-list.ts";

function requireValue<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error("unexpected virtual-list failure");
  return result.value;
}

function source(count: number, label = "row"): VirtualListDataSource<string> {
  return {
    count,
    getKey: (index) => `${label}-${index}`,
    getItem: (index) => `${label}-${index}`,
  };
}

function findRow<Item>(
  window: VirtualListWindow<Item>,
  key: string,
): VirtualListWindow<Item>["rows"][number] {
  const row = window.rows.find((candidate) => candidate.key === key);
  if (row === undefined) throw new Error(`missing row ${key}`);
  return row;
}

describe("SyTUI framework-owned virtual list", () => {
  it("materializes only a bounded keyed window from 10,000 logical rows", () => {
    let keyCalls = 0;
    let itemCalls = 0;
    const list = new VirtualList<string>({
      source: {
        count: 10_000,
        getKey: (index) => {
          keyCalls += 1;
          return `row-${index}`;
        },
        getItem: (index) => {
          itemCalls += 1;
          return `row-${index}`;
        },
      },
      viewport: { columns: 20, rows: 8 },
      overscan: 2,
    });

    const first = requireValue(list.materialize());
    expect(first.totalCount).toBe(10_000);
    expect(first.totalRows).toBe(10_000);
    expect(first.visibleStart).toBe(0);
    expect(first.visibleEnd).toBe(8);
    expect(first.start).toBe(0);
    expect(first.end).toBe(10);
    expect(first.rows).toHaveLength(10);
    expect(first.rows.at(-1)?.key).toBe("row-9");
    expect(keyCalls).toBe(10);
    expect(itemCalls).toBe(10);
    expect(requireValue(list.materialize())).toBe(first);
    expect(keyCalls).toBe(10);
    expect(itemCalls).toBe(10);

    const scrolled = requireValue(list.scrollTo(5_000));
    expect(scrolled.visibleStart).toBe(5_000);
    expect(scrolled.visibleEnd).toBe(5_008);
    expect(scrolled.start).toBe(4_998);
    expect(scrolled.end).toBe(5_010);
    expect(scrolled.rows).toHaveLength(12);
    expect(scrolled.rows.map((row) => row.index)).toEqual(
      Array.from({ length: 12 }, (_, index) => 4_998 + index),
    );
    expect(scrolled.totalCount).toBe(10_000);
    expect(keyCalls).toBe(22);
    expect(itemCalls).toBe(22);
  });

  it("reuses stable keyed rows across overlapping scroll windows", () => {
    const list = new VirtualList<string>({
      source: source(10_000),
      viewport: { columns: 40, rows: 6 },
      overscan: 2,
    });
    const first = requireValue(list.materialize());
    const firstOverlap = findRow(first, "row-5");

    const scrolled = requireValue(list.scrollTo(3));
    const secondOverlap = findRow(scrolled, "row-5");
    expect(secondOverlap).toBe(firstOverlap);
    expect(scrolled.invalidationReason).toBe("scroll");
    expect(scrolled.invalidationEpoch).toBe(first.invalidationEpoch + 1n);
    expect(scrolled.revision).toBe(first.revision + 1n);
  });

  it("reuses cached source results while scrolling through adjacent windows", () => {
    const calls = { getItem: 0, getKey: 0 };
    const list = new VirtualList<string>({
      source: {
        count: 100,
        getKey: (index) => {
          calls.getKey += 1;
          return `row-${index}`;
        },
        getItem: (index) => {
          calls.getItem += 1;
          return `item-${index}`;
        },
      },
      viewport: { columns: 40, rows: 4 },
      overscan: 1,
    });

    requireValue(list.materialize());
    expect(calls).toEqual({ getItem: 5, getKey: 5 });

    const firstScroll = requireValue(list.scrollTo(1));
    expect(firstScroll.rows.map((row) => row.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(calls).toEqual({ getItem: 6, getKey: 6 });

    const secondScroll = requireValue(list.scrollTo(2));
    expect(secondScroll.rows.map((row) => row.index)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(calls).toEqual({ getItem: 7, getKey: 7 });

    requireValue(list.invalidate());
    expect(calls).toEqual({ getItem: 13, getKey: 13 });
  });

  it("keeps the keyed scroll anchor through source insertion and reorder", () => {
    let records = Array.from({ length: 100 }, (_, index) => ({
      id: `row-${index}`,
      value: index,
    }));
    const makeSource = (): VirtualListDataSource<number> => ({
      count: records.length,
      getKey: (index) => (records[index] as { readonly id: string }).id,
      getItem: (index) => (records[index] as { readonly value: number }).value,
      findIndex: (key) => records.findIndex((record) => record.id === key),
    });
    const list = new VirtualList({
      source: makeSource(),
      viewport: { columns: 80, rows: 4 },
      overscan: 1,
    });

    const initial = requireValue(list.scrollTo(40));
    expect(initial.rows.find((row) => row.index === initial.visibleStart)?.key).toBe("row-40");
    expect(list.anchorKey).toBe("row-40");

    records = [
      { id: "inserted", value: -1 },
      ...records.slice(0, 20),
      ...records.slice(20).toReversed(),
    ];
    const updated = requireValue(list.update(makeSource()));

    expect(updated.offset).toBe(80);
    expect(updated.rows.find((row) => row.index === updated.visibleStart)?.key).toBe("row-40");
    expect(list.anchorKey).toBe("row-40");
  });

  it("clamps a reverse scroll delta without rejecting the boundary", () => {
    const list = new VirtualList({
      source: source(100),
      viewport: { columns: 80, rows: 4 },
    });

    expect(requireValue(list.scrollBy(-1)).offset).toBe(0);
  });

  it("keeps rapid scroll materialization bounded for a million-row source", () => {
    const calls = { getItem: 0, getKey: 0 };
    const list = new VirtualList<string>({
      source: {
        count: 1_000_000,
        getKey: (index) => {
          calls.getKey += 1;
          return `row-${index}`;
        },
        getItem: (index) => {
          calls.getItem += 1;
          return `item-${index}`;
        },
      },
      viewport: { columns: 80, rows: 20 },
      overscan: 2,
    });

    const first = requireValue(list.materialize());
    expect(first.rows).toHaveLength(22);
    const scrollSteps = 128;
    for (let offset = 1; offset <= scrollSteps; offset += 1) {
      const window = requireValue(list.scrollTo(offset));
      expect(window.rows.length).toBeLessThanOrEqual(24);
      expect(window.rows[0]?.index).toBe(Math.max(0, offset - 2));
    }

    expect(calls).toEqual({ getItem: 22 + scrollSteps, getKey: 22 + scrollSteps });
  });

  it("invalidates rows and clamps the anchor when data or viewport changes", () => {
    const list = new VirtualList<string>({
      source: source(100),
      viewport: { columns: 20, rows: 10 },
      overscan: 1,
    });
    const initial = requireValue(list.scrollTo(90));
    expect(initial.offset).toBe(90);
    const updated = requireValue(
      list.update({
        count: 12,
        getKey: (index) => `updated-${index}`,
        getItem: (index) => `updated-value-${index}`,
      }),
    );
    expect(updated.offset).toBe(2);
    expect(updated.rows.find((row) => row.index === 2)?.item).toBe("updated-value-2");
    expect(updated.invalidationReason).toBe("data");
    expect(updated.revision).toBe(initial.revision + 1n);

    const resized = requireValue(list.resize({ columns: 80, rows: 4 }));
    expect(resized.viewport).toEqual({ columns: 80, rows: 4 });
    expect(resized.invalidationReason).toBe("resize");
    expect(resized.revision).toBe(updated.revision + 1n);

    const explicit = requireValue(list.invalidate());
    expect(explicit.invalidationReason).toBe("explicit");
    expect(explicit.revision).toBe(resized.revision + 1n);
  });

  it("fails closed for invalid navigation and malformed materialized keys", () => {
    const list = new VirtualList<string>({
      source: source(10),
      viewport: { columns: 20, rows: 4 },
    });
    expect(list.scrollTo(-1)).toMatchObject({ ok: false });

    const malformed = new VirtualList<string>({
      source: {
        count: 1,
        getKey: () => "bad\nkey",
        getItem: () => "value",
      },
      viewport: { columns: 20, rows: 4 },
    });
    expect(malformed.materialize()).toMatchObject({ ok: false });
    expect(
      () =>
        new VirtualList<string>({
          source: source(10),
          viewport: { columns: 20, rows: 32_768 },
          overscan: MAX_VIRTUAL_LIST_MATERIALIZED_ROWS,
        }),
    ).toThrow("overscan must be between 0 and 1024 logical rows");
  });
});
