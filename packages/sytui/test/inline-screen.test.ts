import { describe, expect, it, vi } from "vitest";
import { bindNativeInlineScreen, createInlineScreen } from "../src/host/inline-screen.ts";
import { screenGeometry } from "../src/host/screen.ts";
import { InlineBridge } from "../src/inline-bridge.ts";
import type { ScrollbackSource } from "../src/react/index.ts";

/** How often the footer is asked for again after `row` is written above three rows of 40x12. */
async function repaintsAfter(row: string): Promise<number> {
  const repaintInFull = vi.fn<() => void>();
  const geometry = screenGeometry(
    { screenMode: "split-footer", footerHeight: 3, externalOutputMode: "passthrough" },
    { columns: 40, rows: 12 },
  );
  const inline = createInlineScreen(
    { repaintInFull },
    {
      snapshot: { geometry, requestedFooterHeight: 3 },
      invalidateBaseline: () => undefined,
      setFooterHeight: () => undefined,
    },
    null,
  );
  bindNativeInlineScreen(inline, { writeAbove: () => Promise.resolve() });
  await inline.writeAbove(["short", row]);
  return repaintInFull.mock.calls.length;
}

describe("a line written above the footer", () => {
  it("has the footer drawn again when it is taller than the room above it", async () => {
    // Nine rows of 40 columns; a wide character does not split at the edge.
    expect(await repaintsAfter("x".repeat(361))).toBe(1);
    expect(await repaintsAfter("\u6f22".repeat(181))).toBe(1);
  });

  it("leaves the footer alone when it fits, however many styles it has", async () => {
    expect(await repaintsAfter("x".repeat(100))).toBe(0);
    expect(await repaintsAfter("\u001b[38;2;10;20;30mx\u001b[0m".repeat(40))).toBe(0);
  });
});

/** What a terminal prints, and how the native session under it fares. */
function handOver(options: {
  /** Runs when the terminal has the rows, before the app hears of it. */
  readonly printed?: (app: { lend: () => void; repaintFails: () => void }) => void;
  /** What the session ends a write with that is not as it should, and the attempts it does so for. */
  readonly failure?: Error;
  readonly failures?: number;
  /** Whether the rows are on the terminal although the write failed. */
  readonly printsAnyway?: boolean;
}) {
  const rows: string[] = [];
  const heights: number[] = [];
  const tickets = new Set<number>();
  let attempts = 0;
  let lent = false;
  let repaintFails = false;
  let requestedFooterHeight = 5;
  const geometry = screenGeometry(
    { screenMode: "split-footer", footerHeight: 5, externalOutputMode: "passthrough" },
    { columns: 40, rows: 20 },
  );
  const repaintInFull = vi.fn<() => void>(() => {
    if (repaintFails) throw new Error("the frame cannot be asked for");
  });
  const screen = createInlineScreen(
    { repaintInFull },
    {
      snapshot: {
        geometry,
        get requestedFooterHeight() {
          return requestedFooterHeight;
        },
      },
      invalidateBaseline: () => undefined,
      setFooterHeight: (height) => {
        if (lent) throw new Error("terminal session is suspended");
        requestedFooterHeight = height;
      },
    },
    null,
  );
  bindNativeInlineScreen(screen, {
    setFooterRows: (height) => {
      heights.push(height);
      return Promise.resolve();
    },
    wroteAbove: (ticket) => tickets.has(ticket),
    writeAbove: async (lines, ticket, height) => {
      attempts += 1;
      const failure =
        attempts > (options.failures ?? Number.POSITIVE_INFINITY) ? undefined : options.failure;
      if (failure === undefined || options.printsAnyway === true) {
        rows.push(...lines);
        if (height !== undefined) heights.push(height);
        if (ticket !== undefined) tickets.add(ticket);
      }
      await Promise.resolve();
      options.printed?.({
        lend: () => {
          lent = true;
        },
        repaintFails: () => {
          repaintFails = true;
        },
      });
      if (failure !== undefined) throw failure;
    },
  });
  const bridge = new InlineBridge();
  bridge.configure(true, true, 5);
  bridge.link({
    screen,
    session: () => ({ isDisposed: () => false, paintDetached: () => ["reply 0", "reply 1"] }),
  });
  let claimed = 0;
  const emitted = vi.fn<(upTo: number) => void>();
  const source: ScrollbackSource = {
    rendered: () => 1,
    pending: () =>
      claimed > 0
        ? []
        : [{ index: 0, target: { session: "1", node: "1", generation: "1" }, mark: undefined }],
    claim: (upTo) => {
      claimed = upTo;
    },
    retained: () => [],
    reset: () => undefined,
    emitted,
  };
  bridge.register(source);
  /** The reply leaves the footer, which is two rows high from then on. */
  const finish = (): void =>
    bridge.onApplied({
      transaction: "7",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      columns: 40,
      rows: 20,
      contentRows: 2,
    });
  return { bridge, emitted, finish, heights, repaintInFull, rows };
}

describe("a reply that moves from the footer to the scrollback", () => {
  const printed = ["reply 0", "reply 1"];

  it("is printed once when the terminal is lent before the app hears of the print", async () => {
    const { emitted, finish, rows } = handOver({ printed: ({ lend }) => lend() });
    finish();
    await vi.waitFor(() => expect(emitted).toHaveBeenCalledWith(1));
    expect(rows).toEqual(printed);
  });

  it("is printed once when the footer cannot be asked for again after it", async () => {
    const { emitted, finish, rows } = handOver({ printed: ({ repaintFails }) => repaintFails() });
    finish();
    await vi.waitFor(() => expect(emitted).toHaveBeenCalledWith(1));
    expect(rows).toEqual(printed);
  });

  it("is printed once when the session fails after the terminal has taken it", async () => {
    const { emitted, finish, rows } = handOver({
      failure: new Error("native terminal control was cancelled"),
      printsAnyway: true,
    });
    finish();
    await vi.waitFor(() => expect(emitted).toHaveBeenCalledWith(1));
    expect(rows).toEqual(printed);
  });

  it("is printed after all when the session refuses it at first, and the footer is drawn in full", async () => {
    const { emitted, finish, heights, repaintInFull, rows } = handOver({
      failure: new Error("queue is full"),
      failures: 1,
    });
    finish();
    await vi.waitFor(() => expect(emitted).toHaveBeenCalledWith(1));
    expect(rows).toEqual(printed);
    expect(heights).toEqual([2]);
    expect(repaintInFull).toHaveBeenCalled();
  });

  it("leaves the footer its new height when it can never be printed", async () => {
    const { bridge, finish, heights, rows } = handOver({
      failure: new Error("SYTUI_NAPI_INVALID_INPUT: too large"),
    });
    finish();
    await bridge.finishOutput();
    expect(rows).toEqual([]);
    expect(heights).toEqual([2]);
  });
});
