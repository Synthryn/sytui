/** @jsxImportSource @synthryn/sytui */
/** A frame that waits for room while the frame before it is given up. */
/* oxlint-disable typescript/unbound-method, typescript/no-this-alias -- the output stream is spied on at its prototype to capture what the app writes */
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SharedElement, SharedElementTransition } from "../src/index.ts";
import type * as CommitDispatch from "../src/host/native-commit-dispatch.ts";
import type * as RootAbort from "../src/native-facade-root-abort.ts";
import type * as Reconciler from "../src/native-facade-reconciler.ts";
import { render } from "../src/testing.ts";
import { TestOutputStream } from "../src/testing-streams.ts";
import { eventually } from "./support/eventually.ts";

const NEW_COLUMNS = 30;
const CLEAR_SCREEN = "\u001b[2J";

const lab = vi.hoisted(() => ({
  repaint: (): void => undefined,
  change: (): void => undefined,
  /** Ask for a repaint behind the next frame, and refuse every frame until what `roomAfter` names. */
  armed: false,
  full: false,
  roomAfter: "given up" as "given up" | "render retired" | "a frame for the new size",
  refusals: 0,
  givenUp: 0,
  commits: 0,
  fullFrames: 0,
}));

vi.mock("../src/native-facade-reconciler.ts", async (original) => {
  const actual = await original<typeof Reconciler>();
  return {
    ...actual,
    createNativeFacadeReconciler: (
      ...args: Parameters<typeof actual.createNativeFacadeReconciler>
    ) => {
      const reconciler = actual.createNativeFacadeReconciler(...args);
      lab.repaint = reconciler.forceNativeFullFrame;
      return reconciler;
    },
  };
});

vi.mock("../src/host/native-commit-dispatch.ts", async (original) => {
  const actual = await original<typeof CommitDispatch>();
  return {
    ...actual,
    commitNativeSubmission: (...args: Parameters<typeof actual.commitNativeSubmission>) => {
      const [, submission] = args;
      const context = "context" in submission ? submission.context : undefined;
      if (lab.full) {
        lab.refusals += 1;
        if (lab.roomAfter === "a frame for the new size" && context?.columns === NEW_COLUMNS)
          lab.full = false;
        throw new Error(
          "SYTUI_NAPI_INVALID_STATE: native pending work queue is full (4194419 > 4194304)",
        );
      }
      const acknowledgement = actual.commitNativeSubmission(...args);
      lab.commits += 1;
      if (context?.fullFrame === true) lab.fullFrames += 1;
      if (lab.armed) {
        lab.armed = false;
        lab.full = true;
        lab.repaint();
      }
      return acknowledgement;
    },
  };
});

vi.mock("../src/native-facade-root-abort.ts", async (original) => {
  const actual = await original<typeof RootAbort>();
  return {
    ...actual,
    cleanupNativeFacadePublicationContext: (
      ...args: Parameters<typeof actual.cleanupNativeFacadePublicationContext>
    ) => {
      actual.cleanupNativeFacadePublicationContext(...args);
      if (!lab.full || !args[4]) return;
      lab.givenUp += 1;
      if (lab.roomAfter === "given up") lab.full = false;
    },
    abortNativeFacadeRootCommit: (
      ...args: Parameters<typeof actual.abortNativeFacadeRootCommit>
    ) => {
      actual.abortNativeFacadeRootCommit(...args);
      if (lab.roomAfter === "render retired") lab.full = false;
    },
  };
});

function Scene({ right, label }: { readonly right: boolean; readonly label: string }) {
  const badge = (
    <SharedElement name="badge">
      <span>badge</span>
    </SharedElement>
  );
  return (
    <SharedElementTransition>
      <div className="flex-col">
        <span>{label}</span>
        <div className="flex-row">
          <div key="left" className="w-[80px]">
            {right ? null : badge}
          </div>
          <div key="right" className="w-[80px]">
            {right ? badge : null}
          </div>
        </div>
      </div>
    </SharedElementTransition>
  );
}

function Changing() {
  const [changed, setChanged] = useState(false);
  lab.change = () => setChanged(true);
  return <Scene right={changed} label={changed ? "after" : "before"} />;
}

/** Collects what the app writes to the terminal. */
function watchOutput(): { text: string } {
  const output = { text: "" };
  const write = TestOutputStream.prototype.write;
  vi.spyOn(TestOutputStream.prototype, "write").mockImplementation(function (
    this: TestOutputStream,
    ...args
  ) {
    const [data]: unknown[] = args;
    output.text += data instanceof Uint8Array ? Buffer.from(data).toString() : String(data);
    return Reflect.apply(write, this, args);
  });
  return output;
}

describe("a repaint that waits for room behind a frame that is given up", () => {
  afterEach(() => {
    Object.assign(lab, { armed: false, full: false, refusals: 0, givenUp: 0 });
    vi.restoreAllMocks();
  });

  it.each(["given up", "render retired"] as const)(
    "is made with the frame that follows when there is room once the frame is %s",
    async (roomAfter) => {
      const output = watchOutput();
      const view = await render(<Scene right={false} label="first" />, { columns: 40, rows: 5 });
      output.text = "";

      Object.assign(lab, { armed: true, roomAfter, fullFrames: 0 });
      await view.rerender(<Scene right label="second" />);

      expect(lab.refusals).toBeGreaterThan(0);
      expect(lab.givenUp).toBe(1);
      expect(lab.fullFrames).toBe(1);
      expect(output.text).toContain(CLEAR_SCREEN);
      expect(view.frame()).toContain("second");
      expect(view.frame()).not.toContain("first");

      await view.rerender(<Scene right label="third" />);
      expect(view.frame()).toContain("third");
      await view.unmount();
    },
  );

  it("is made when the app does nothing more after the change that overtook it", async () => {
    const view = await render(<Changing />, { columns: 40, rows: 5 });
    Object.assign(lab, { armed: true, roomAfter: "given up", fullFrames: 0 });

    lab.change();

    await eventually(() => expect(lab).toMatchObject({ givenUp: 1, fullFrames: 1 }));
    await eventually(() => expect(view.frame()).toContain("after"));
    await view.unmount();
  });

  it("is made at the new size when the window is resized while it waits", async () => {
    const view = await render(<Scene right={false} label="resting" />, { columns: 40, rows: 5 });
    Object.assign(lab, { full: true, roomAfter: "a frame for the new size", fullFrames: 0 });
    lab.repaint();
    await eventually(() => expect(lab.refusals).toBeGreaterThan(0));

    await view.user.resize(NEW_COLUMNS, 5);

    expect(lab.fullFrames).toBe(1);
    expect(view.frame()).toContain("resting");
    await view.unmount();
  });

  it("is made once per request while every frame is given up, and then the app rests", async () => {
    const view = await render(<Scene right={false} label="start" />, { columns: 40, rows: 5 });
    lab.roomAfter = "given up";
    for (let move = 1; move <= 6; move += 1) {
      lab.armed = true;
      lab.fullFrames = 0;
      await view.rerender(<Scene right={move % 2 === 1} label={`move ${String(move)}`} />);
      expect(lab.givenUp).toBe(move);
      expect(lab.fullFrames).toBe(1);
      expect(view.frame()).toContain(`move ${String(move)}`);
    }
    lab.commits = 0;
    lab.fullFrames = 0;
    await view.user.advanceTime(1000);
    await view.user.advanceTime(1000);
    // Each step of the clock draws one frame; none follows from the repaints.
    expect(lab).toMatchObject({ commits: 2, fullFrames: 0 });
    await view.unmount();
  });
});
