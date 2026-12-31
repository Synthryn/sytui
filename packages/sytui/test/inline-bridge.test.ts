import { hostname } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InlineBridge } from "../src/inline-bridge.ts";
import type { ScrollbackMark, ScrollbackSource } from "../src/react/index.ts";
import type { InlineScreen } from "../src/host/inline-screen.ts";
import type { NativeInputTarget } from "../src/host/native-public-types.ts";

const text = ["alpha beta gamma delta", "two", "three"];

function targetOf(index: number): NativeInputTarget {
  return { session: "1", node: String(index), generation: "1" };
}

/** Stands in for the native detached paint. */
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

function harness(retain: number, limit = text.length, marks: readonly ScrollbackMark[] = []) {
  const log: string[] = [];
  let disturbances = 0;
  const reports: string[] = [];
  const screen: InlineScreen = {
    disturbances: () => disturbances,
    placeFooter: () => undefined,
    report: (sequence) => {
      reports.push(sequence);
      return Promise.resolve();
    },
    setFooterRows: () => Promise.resolve(),
    rewriteAbove: (replaced, rows) => {
      log.push(replaced === null ? "<clear>" : `<replace ${replaced.length}>`, ...rows);
      return Promise.resolve();
    },
    writeAbove: (rows) => {
      disturbances += 1;
      log.push(...rows);
      return Promise.resolve();
    },
    clearScrollback: () => {
      log.push("<clear>");
      return Promise.resolve();
    },
  };
  let painted: readonly (readonly string[])[] | undefined;
  let disposed = false;
  const session = {
    isDisposed: () => disposed,
    paintDetached: (target: NativeInputTarget, columns: number) =>
      painted?.[Number(target.node)] ?? wrap(text[Number(target.node)] ?? "", columns),
  };
  const bridge = new InlineBridge();
  bridge.configure(true, false, 1, retain);
  bridge.link({ screen, session: () => session });
  let shown = limit;
  let claimed = 0;
  let floor = 0;
  const source: ScrollbackSource = {
    rendered: () => shown,
    pending: () =>
      Array.from({ length: Math.max(0, shown - claimed) }, (_, offset) => ({
        index: claimed + offset,
        target: targetOf(claimed + offset),
        mark: marks[claimed + offset],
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
  /** `items` stand in for what the paint of each item returns from this commit on. */
  const commit = (columns: number, rows = 12, items?: readonly (readonly string[])[]): void => {
    painted = items ?? painted;
    bridge.onApplied({
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      columns,
      rows,
      contentRows: 1,
    });
  };
  const dispose = (): void => {
    disposed = true;
  };
  /** From the next commit on the app has rendered `count` items. */
  const show = (count: number): void => {
    shown = count;
  };
  return { bridge, log, commit, screen, reports, dispose, show };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Makes the screen refuse its next `count` writes, as a session that cannot queue them does. */
function refuse(screen: InlineScreen, count: number): void {
  const writeAbove = screen.writeAbove.bind(screen);
  const rewriteAbove = screen.rewriteAbove.bind(screen);
  let left = count;
  const refused = (): boolean => left-- > 0;
  Object.assign(screen, {
    writeAbove: (rows: readonly string[]) =>
      refused() ? Promise.reject(new Error("queue is full")) : writeAbove(rows),
    rewriteAbove: (replaced: readonly string[] | null, rows: readonly string[], kept: number) =>
      refused() ? Promise.reject(new Error("queue is full")) : rewriteAbove(replaced, rows, kept),
  });
}

/** Makes the screen refuse every write that holds `row`, as a session does that can never take it. */
function refuseForEver(screen: InlineScreen, row: string) {
  const writeAbove = screen.writeAbove.bind(screen);
  const refused = vi.fn<() => Promise<void>>(() =>
    Promise.reject(new Error("SYTUI_NAPI_INVALID_INPUT: too large")),
  );
  Object.assign(screen, {
    writeAbove: (rows: readonly string[]) => (rows.includes(row) ? refused() : writeAbove(rows)),
  });
  return refused;
}

describe("InlineBridge refused writes", () => {
  it("writes refused items again, ahead of the ones that follow", async () => {
    const { log, commit, screen } = harness(0, 3);
    refuse(screen, 3);
    commit(40);
    await vi.waitFor(() => expect(log).toEqual(["alpha beta gamma delta", "two", "three"]));
  });

  it("asks no more once the session is disposed", async () => {
    const { bridge, commit, screen, reports, dispose } = harness(0, 1);
    refuse(screen, Number.POSITIVE_INFINITY);
    const refused = vi.spyOn(screen, "writeAbove");
    commit(40);
    await vi.waitFor(() => expect(refused).toHaveBeenCalled());
    dispose();
    // It waits for the writes before it, which would go on for ever.
    bridge.setWorkingDirectory("/after");
    await vi.waitFor(() => expect(reports.at(-1)).toContain("/after"));
  });

  it("clears nothing until the rows to follow are taken", async () => {
    const { log, commit, screen } = harness(10);
    commit(40);
    await tick();
    await screen.writeAbove(["a console line"]);
    log.length = 0;
    refuse(screen, 1);
    commit(12);
    await vi.waitFor(() =>
      expect(log).toEqual(["<clear>", "alpha beta", "gamma delta", "two", "three"]),
    );
  });

  it("goes on after rows that would be refused for ever, and lays out anew without them", async () => {
    const { log, commit, screen } = harness(10, 3);
    const huge = "x".repeat(2 * 1024 * 1024);
    const asked = refuseForEver(screen, huge);
    commit(40, 12, [["one"], [huge], ["three"]]);
    await vi.waitFor(() => expect(log).toEqual(["one", "three"]));
    expect(asked).toHaveBeenCalledTimes(1);
    commit(20, 12, [["one"], ["two"], ["three"]]);
    await vi.waitFor(() => expect(log).toEqual(["one", "three", "<clear>", "one", "two", "three"]));
  });

  it("cuts a large flush between items, and a large item between rows", async () => {
    const { commit, screen } = harness(0, 3);
    const writes: number[] = [];
    Object.assign(screen, {
      writeAbove: (rows: readonly string[]) => {
        writes.push(rows.length);
        return Promise.resolve();
      },
    });
    const half = "x".repeat(600 * 1024);
    commit(40, 12, [[half], [half, half], ["end"]]);
    await vi.waitFor(() => expect(writes).toEqual([1, 1, 2]));
  });
});

/** An app whose footer follows its content, on a screen that refuses its first `refusals` heights. */
function sized(refusals: number) {
  const { bridge, screen } = harness(0, 0);
  bridge.configure(true, true, 1);
  const heights: number[] = [];
  const asked: number[] = [];
  Object.assign(screen, {
    setFooterRows: (rows: number) => {
      asked.push(rows);
      if (asked.length <= refusals) return Promise.reject(new Error("queue is full"));
      heights.push(rows);
      return Promise.resolve();
    },
  });
  const commit = (contentRows: number): void =>
    bridge.onApplied({
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      columns: 40,
      rows: 12,
      contentRows,
    });
  return { asked, heights, commit };
}

describe("InlineBridge footer height", () => {
  it("asks again for a refused height without another commit", async () => {
    const { heights, commit } = sized(2);
    commit(8);
    await vi.waitFor(() => expect(heights).toEqual([8]));
  });

  it("gives up a refused height for a newer one", async () => {
    const { asked, heights, commit } = sized(1);
    commit(8);
    commit(5);
    await vi.waitFor(() => expect(heights).toEqual([5]));
    expect(asked).toEqual([5, 5]);
  });
});

describe("InlineBridge resize rebuild", () => {
  it("rewrites the items at the new width, in place of the old rows", async () => {
    const { log, commit } = harness(10);
    commit(40);
    await tick();
    expect(log).toEqual(["alpha beta gamma delta", "two", "three"]);
    log.length = 0;
    commit(12);
    await tick();
    expect(log).toEqual(["<replace 3>", "alpha beta", "gamma delta", "two", "three"]);
  });

  it("clears instead when other output was written after the items", async () => {
    const { log, commit, screen } = harness(10);
    commit(40);
    await tick();
    await screen.writeAbove(["a console line"]);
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
    expect(log).toEqual(["<replace 0>"]);
  });

  it("replays only the most recent items up to the limit", async () => {
    const { log, commit } = harness(2);
    commit(40);
    await tick();
    log.length = 0;
    commit(12);
    await tick();
    expect(log).toEqual(["<replace 2>", "two", "three"]);
  });
});

describe("InlineBridge shell integration", () => {
  it("puts each item's mark on its first row", async () => {
    const { log, commit } = harness(0, 3, ["prompt", "output", { end: 1 }]);
    commit(12);
    await tick();
    expect(log).toEqual([
      "\u001b]133;A;redraw=0\u001b\\alpha beta",
      "gamma delta",
      "\u001b]133;C\u001b\\two",
      "\u001b]133;D;1\u001b\\three",
    ]);
  });

  it("reports the working directory percent-encoded and refuses control characters", async () => {
    const { bridge, commit, reports } = harness(0);
    commit(40);
    await tick();
    reports.length = 0;
    bridge.setWorkingDirectory("/tmp/a b;c");
    await tick();
    expect(reports).toEqual([`\u001b]7;file://${hostname()}/tmp/a%20b;c\u001b\\`]);
    expect(() => bridge.setWorkingDirectory("/tmp/\u001b]0;x")).toThrow(TypeError);
    expect(reports).toHaveLength(1);
  });
});

describe("InlineBridge items that wait", () => {
  it("go out in one write, in order and apart from other output", async () => {
    const { bridge, log, commit, screen, show } = harness(0, 1);
    const written: (readonly string[])[] = [];
    const answer = Promise.withResolvers<void>();
    Object.assign(screen, {
      writeAbove: async (rows: readonly string[]) => {
        written.push(rows);
        if (written.length === 1) await answer.promise;
        log.push(...rows);
      },
    });
    const items = Array.from({ length: 6 }, (_, item) => [`item ${item}`]);
    commit(40, 12, items);
    await vi.waitFor(() => expect(written).toHaveLength(1));
    for (const count of [2, 3, 4]) {
      show(count);
      commit(40);
    }
    const logged = bridge.writeRows(["logged"]);
    for (const count of [5, 6]) {
      show(count);
      commit(40);
    }
    answer.resolve();
    await Promise.all([logged, bridge.finishOutput()]);
    expect(written).toEqual([
      ["item 0"],
      ["item 1", "item 2", "item 3"],
      ["logged"],
      ["item 4", "item 5"],
    ]);
    expect(log).toEqual(written.flat());
  });
});

describe("InlineBridge captured rows", () => {
  it("writes them in turn with Scrollback rows, those that wait in one write", async () => {
    const { bridge, log, commit, screen } = harness(0);
    const written: (readonly string[])[] = [];
    const writeAbove = screen.writeAbove.bind(screen);
    Object.assign(screen, {
      writeAbove: (rows: readonly string[]) => {
        written.push(rows);
        return writeAbove(rows);
      },
    });
    refuse(screen, 2);
    commit(40);
    await Promise.all([bridge.writeRows(["first"]), bridge.writeRows(["second"])]);
    expect(log).toEqual([...text, "first", "second"]);
    expect(written.at(-1)).toEqual(["first", "second"]);
  });

  it("keeps at most a mebibyte waiting and says what it dropped", async () => {
    const { bridge, log, screen } = harness(0);
    const half = "x".repeat(600_000);
    refuse(screen, 1);
    const all = [`0${half}`, `1${half}`, `2${half}`, `3${half}`].map((row) =>
      bridge.writeRows([row]),
    );
    await Promise.all(all);
    // The first was already on its way; of those that waited behind it only the newest fits.
    expect(log.map((row) => row.replace(/x+$/u, ""))).toEqual([
      "0",
      "[2 earlier lines dropped: more than 1 MiB waited for the terminal]",
      "3",
    ]);
  });

  it("gives rows back when the terminal takes none as the app closes", async () => {
    const { bridge, screen } = harness(0);
    refuse(screen, Number.POSITIVE_INFINITY);
    const first = bridge.writeRows(["one"]);
    const second = bridge.writeRows(["two"]);
    const refused = Promise.allSettled([first, second]);
    await bridge.finishRows(refused.then(() => undefined));
    expect((await refused).map(({ status }) => status)).toEqual(["rejected", "rejected"]);
  });
});

describe("InlineBridge finishOutput", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits until the items that the last draw brought are written", async () => {
    const { bridge, commit, log } = harness(0);
    await bridge.finishOutput(() => {
      setTimeout(() => commit(40), 5);
      return Promise.resolve();
    });
    expect(log).toEqual(["alpha beta gamma delta", "two", "three"]);
  });

  it("gives up on items that are never written", async () => {
    vi.useFakeTimers();
    const { bridge, log } = harness(0);
    const finished = bridge.finishOutput(() => Promise.resolve());
    await vi.advanceTimersByTimeAsync(1000);
    await finished;
    expect(log).toEqual([]);
  });

  it("writes the last items without the answer they wait for", async () => {
    vi.useFakeTimers();
    const { bridge, commit, log, screen } = harness(0);
    const ended = Promise.withResolvers<void>();
    const write = screen.writeAbove.bind(screen);
    screen.writeAbove = (rows) => ended.promise.then(() => write(rows));
    screen.endFooterAnswers = () => ended.resolve();
    commit(40);
    const finished = bridge.finishOutput(() => Promise.resolve());
    await vi.advanceTimersByTimeAsync(1000);
    await finished;
    expect(log).toEqual(["alpha beta gamma delta", "two", "three"]);
  });

  it("does not hold up an app whose draw fails after its items were written", async () => {
    const { bridge, commit, log } = harness(0);
    commit(40);
    await bridge.finishOutput(() => Promise.reject(new Error("no frame")));
    expect(log).toHaveLength(3);
  });
});

describe("working directory reports", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("go to the terminal of an app that uses the whole screen", async () => {
    const written: string[] = [];
    const bridge = new InlineBridge();
    bridge.configure(false, false, 0);
    bridge.link({
      screen: harness(0).screen,
      session: () => ({
        isDisposed: () => false,
        writeTerminalSequence: (sequence) => {
          written.push(new TextDecoder().decode(sequence));
          return Promise.resolve();
        },
      }),
    });

    bridge.setWorkingDirectory("/srv/app");

    await vi.waitFor(() =>
      expect(written).toEqual([`\u001b]7;file://${hostname()}/srv/app\u001b\\`]),
    );
  });

  it("leave out a start folder that cannot be named instead of failing the commit", async () => {
    vi.spyOn(process, "cwd").mockReturnValue("/tmp/we\nird");
    const { log, commit, reports } = harness(0);

    commit(80);

    await vi.waitFor(() => expect(log).toEqual(text));
    expect(reports).toEqual([]);
  });
});
