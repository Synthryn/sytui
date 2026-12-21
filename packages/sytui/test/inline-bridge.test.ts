import { describe, expect, it } from "vitest";
import { InlineBridge } from "../src/inline-bridge.ts";
import type { ScrollbackSource } from "../src/react/index.ts";
import type { InlineScreen } from "../src/host/inline-screen.ts";
import type { NativeInputTarget } from "../src/host/native-public-types.ts";

const text = ["alpha beta gamma delta", "two", "three"];

function targetOf(index: number): NativeInputTarget {
  return { session: "1", node: String(index), generation: "1" };
}

/** Paints item `node` word-wrapped at `columns`, as the native detached paint would. */
function wrap(item: string, columns: number): string[] {
  const rows: string[] = [];
  let row = "";
  for (const word of item.split(" ")) {
    if (row !== "" && row.length + 1 + word.length > columns) {
      rows.push(row);
      row = word;
    } else row = row === "" ? word : `${row} ${word}`;
  }
  return [...rows, row];
}

function harness(retain: number, limit = text.length) {
  const log: string[] = [];
  const screen: InlineScreen = {
    setFooterRows: () => Promise.resolve(),
    writeAbove: (rows) => {
      log.push(...rows);
      return Promise.resolve();
    },
    clearScrollback: () => {
      log.push("<clear>");
      return Promise.resolve();
    },
  };
  const session = {
    paintDetached: (target: NativeInputTarget, columns: number) =>
      wrap(text[Number(target.node)] ?? "", columns),
  };
  const bridge = new InlineBridge();
  bridge.configure(true, false, 1, retain);
  bridge.link({ screen, session: () => session });
  let claimed = 0;
  let floor = 0;
  const source: ScrollbackSource = {
    pending: () =>
      Array.from({ length: Math.max(0, limit - claimed) }, (_, offset) => ({
        index: claimed + offset,
        target: targetOf(claimed + offset),
      })),
    claim: (upTo) => {
      claimed = Math.max(claimed, upTo);
    },
    retained: () => {
      const from = Math.max(floor, claimed - retain);
      return Array.from({ length: claimed - from }, (_, offset) => ({
        index: from + offset,
        target: targetOf(from + offset),
      }));
    },
    reset: () => {
      floor = claimed;
    },
    emitted: () => undefined,
  };
  bridge.register(source);
  const commit = (columns: number, rows = 12): void =>
    bridge.onApplied({
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      columns,
      rows,
      contentRows: 1,
    });
  return { bridge, log, commit };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("InlineBridge resize rebuild", () => {
  it("clears the scrollback and replays the items at the new width, in order", async () => {
    const { log, commit } = harness(10);
    commit(40);
    await tick();
    expect(log).toEqual(["alpha beta gamma delta", "two", "three"]);
    log.length = 0;
    commit(12);
    await tick();
    expect(log).toEqual(["<clear>", "alpha beta", "gamma delta", "two", "three"]);
  });

  it("preserve mode does not replay", async () => {
    const { log, commit } = harness(0);
    commit(40);
    await tick();
    log.length = 0;
    commit(12);
    await tick();
    expect(log).toEqual([]);
  });

  it("a height-only change does not replay", async () => {
    const { log, commit } = harness(10);
    commit(40);
    await tick();
    log.length = 0;
    commit(40, 6);
    await tick();
    expect(log).toEqual([]);
  });

  it("replays nothing from before a clearScrollback", async () => {
    const { log, commit, bridge } = harness(10);
    commit(40);
    await tick();
    await bridge.clearScrollback();
    log.length = 0;
    commit(12);
    await tick();
    expect(log).toEqual(["<clear>"]);
  });

  it("replays only the most recent items up to the limit", async () => {
    const { log, commit } = harness(2);
    commit(40);
    await tick();
    log.length = 0;
    commit(12);
    await tick();
    expect(log).toEqual(["<clear>", "two", "three"]);
  });
});
