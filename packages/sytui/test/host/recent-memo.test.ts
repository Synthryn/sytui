import { describe, expect, it } from "vitest";

import { RecentMemo } from "../../src/host/recent-memo.ts";

const remembered = (...entries: readonly string[]): readonly string[] => {
  const memo = new RecentMemo<string>(4, (entry) => entry[0]);
  for (const entry of entries) memo.remember(entry);
  return memo.entries();
};

describe("RecentMemo", () => {
  it("keeps the newest of a kind however many of another follow", () => {
    expect(remembered("a1", "a2", "b1", "b2", "b3", "b4", "b5", "b6")).toEqual([
      "a2",
      "b4",
      "b5",
      "b6",
    ]);
  });

  it("drops the oldest of a single kind", () => {
    expect(remembered("a1", "a2", "a3", "a4", "a5")).toEqual(["a2", "a3", "a4", "a5"]);
  });
});
