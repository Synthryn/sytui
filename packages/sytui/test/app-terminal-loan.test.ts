import { describe, expect, it, vi } from "vitest";
import { AppTerminalLoan, type LoanableApp } from "../src/app-terminal-loan.ts";
import { FrameHold } from "../src/host/frame-hold.ts";
import type { TerminalLender } from "../src/host/terminal-loan.ts";
import { writeSequence } from "../src/terminal-services/send.ts";

/** `interrupt` stands for a Ctrl+C typed while the terminal is given away: whether it ends the app. */
function setup(end: () => boolean = () => true, interrupt?: boolean) {
  const events: string[] = [];
  const snapshot = { state: "active" };
  const app: LoanableApp = {
    snapshot,
    holdFrames: () => {
      events.push("hold");
      return Promise.resolve();
    },
    releaseFrames: () => void events.push("release"),
    repaintInFull: () => void events.push("repaint"),
    interrupt: () => interrupt === true,
  };
  const lender: TerminalLender = {
    lend: (endsApp) => {
      events.push("lend");
      if (interrupt !== undefined) endsApp();
      return Promise.resolve({
        run: async (work) => work(),
        end: () => {
          events.push("end");
          return end();
        },
      });
    },
  };
  return { app, events, lender, loan: new AppTerminalLoan(lender, app), snapshot };
}

function terminal(loan: AppTerminalLoan) {
  const write = vi.fn<(sequence: Uint8Array) => Promise<void>>(() => Promise.resolve());
  return { source: { session: { writeTerminalSequence: write }, gate: loan }, write };
}

describe("withTerminal", () => {
  it("stops frames before lending and repaints only after the terminal is back", async () => {
    const { events, loan } = setup();

    await expect(
      loan.withTerminal(() => {
        events.push("work");
        return 7;
      }),
    ).resolves.toBe(7);

    expect(events.slice(0, 4)).toEqual(["hold", "lend", "work", "end"]);
    expect(events.at(4)).toBe("release");
    expect(events.filter((event) => event === "repaint")).toHaveLength(1);
    expect(loan.lent).toBe(false);
  });

  it("takes the last frame without waiting for its pictures, until the terminal is back", async () => {
    const { events, loan } = setup();
    loan.allowPictureWait = (allowed) => void events.push(`wait ${String(allowed)}`);

    await loan.withTerminal(() => events.push("work"));

    expect(events.slice(0, 2)).toEqual(["wait false", "hold"]);
    expect(events.indexOf("wait true")).toBeGreaterThan(events.indexOf("end"));
  });

  it("rejects with the very error the work threw, after taking the terminal back", async () => {
    const { events, loan } = setup();
    const failure = new Error("editor failed");

    await expect(
      loan.withTerminal(() => {
        throw failure;
      }),
    ).rejects.toBe(failure);

    expect(events).toContain("repaint");
    await expect(loan.withTerminal(() => "again")).resolves.toBe("again");
  });

  it("refuses a nested call and still completes the outer one", async () => {
    const { loan } = setup();

    await loan.withTerminal(async () => {
      await expect(loan.withTerminal(() => undefined)).rejects.toMatchObject({
        code: "SYTUI_APP_TERMINAL_LENT",
      });
    });

    expect(loan.lent).toBe(false);
  });

  it.each([
    ["new", "SYTUI_APP_NOT_STARTED"],
    ["closed", "SYTUI_APP_CLOSED"],
  ])("refuses an app that is %s without touching the terminal", async (state, code) => {
    const { events, loan, snapshot } = setup();
    snapshot.state = state;

    await expect(loan.withTerminal(() => undefined)).rejects.toMatchObject({ code });

    expect(events).toEqual([]);
  });

  it("refuses an app without a terminal", async () => {
    const { app } = setup();
    const work = vi.fn<() => void>();

    await expect(new AppTerminalLoan(undefined, app).withTerminal(work)).rejects.toMatchObject({
      code: "SYTUI_APP_TERMINAL_UNAVAILABLE",
    });

    expect(work).not.toHaveBeenCalled();
  });

  it("reports both failures when the terminal does not come back either", async () => {
    const lost = new Error("terminal lost");
    const failure = new Error("editor failed");
    const { loan } = setup(() => {
      throw lost;
    });

    await expect(loan.withTerminal(() => Promise.reject(failure))).rejects.toMatchObject({
      errors: [failure, lost],
    });
  });

  it("starts nothing once a Ctrl+C typed meanwhile ends the app", async () => {
    const { loan } = setup(undefined, true);
    const work = vi.fn<() => void>();
    await expect(loan.withTerminal(work)).rejects.toMatchObject({ code: "SYTUI_APP_CLOSED" });
    expect(work).not.toHaveBeenCalled();
  });

  it("goes on when the app keeps that Ctrl+C", async () => {
    const { loan } = setup(undefined, false);
    await expect(loan.withTerminal(() => "ran")).resolves.toBe("ran");
  });

  it("does not repaint an app that closed meanwhile", async () => {
    const { events, loan } = setup();

    await loan.withTerminal(() => loan.close());

    expect(events).toContain("end");
    expect(events).not.toContain("repaint");
  });
});

describe("a terminal write while the terminal is lent", () => {
  const title = new TextEncoder().encode("title");

  it("waits for the terminal, and does not make the work wait for itself", async () => {
    const { loan } = setup();
    const { source, write } = terminal(loan);
    const finish = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const lent = loan.withTerminal(async () => {
      await expect(writeSequence(source, title)).resolves.toEqual({ written: true });
      started.resolve();
      await finish.promise;
    });
    await started.promise;
    const outside = writeSequence(source, title);
    expect(write).not.toHaveBeenCalled();

    finish.resolve();
    await lent;

    await expect(outside).resolves.toEqual({ written: true });
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("is dropped when the app closes first", async () => {
    const { loan } = setup();
    const { source, write } = terminal(loan);
    const finish = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const lent = loan.withTerminal(() => {
      started.resolve();
      return finish.promise;
    });
    await started.promise;
    const outside = writeSequence(source, title);

    loan.close();
    finish.resolve();
    await lent;

    await expect(outside).resolves.toMatchObject({ written: false });
    expect(write).not.toHaveBeenCalled();
  });
});

describe("FrameHold", () => {
  it("waits for the frame in flight and keeps later ones back until released", async () => {
    const frames = new FrameHold(() => undefined);
    const first = Promise.withResolvers<void>();
    const events: string[] = [];
    const drawing = frames.draw(async () => {
      await first.promise;
      events.push("first");
    });
    const held = frames.hold().then(() => events.push("held"));
    const later = frames.draw(() => {
      events.push("later");
      return Promise.resolve();
    });

    first.resolve();
    await Promise.all([drawing, held]);
    expect(events).toEqual(["first", "held"]);

    frames.release();
    await later;
    expect(events).toEqual(["first", "held", "later"]);
  });

  it("lets waiting frames through once closed, and holds none after", async () => {
    const frames = new FrameHold(() => undefined);
    await frames.hold();
    const waiting = frames.draw(() => Promise.resolve("drawn"));
    frames.close();
    await expect(waiting).resolves.toBe("drawn");

    await frames.hold();
    expect(frames.held).toBe(false);
  });
});
