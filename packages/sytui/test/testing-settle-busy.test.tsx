import { AsyncResource } from "node:async_hooks";
import { setImmediate as nextTurn } from "node:timers/promises";
import { useEffect, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Button } from "../src/index.ts";
import { settle } from "../src/settled.ts";
import { render, type RenderResult } from "../src/testing.ts";

/** One step of SyTUI's spinners. */
const STEP_MS = 80;
const CHAIN = 6;
/** Turns of the event loop after which a wait is taken to have no end. */
const ENDLESS = 1_000;
/** A wait that took the steps of an interval for effects would see more of them than this. */
const FOLLOWED = 100;

let view: RenderResult | undefined;

/** Each commit starts the next state in an effect. */
function Chain(): ReactElement {
  const [link, setLink] = useState(0);
  useEffect(() => {
    if (link < CHAIN) setLink(link + 1);
  }, [link]);
  return <div>{`link ${link}`}</div>;
}

function ImportScreen(): ReactElement {
  const [isRunning, setIsRunning] = useState(false);
  return (
    <div className="flex flex-col">
      <Button autoFocus onPress={() => setIsRunning(true)}>
        Import
      </Button>
      {isRunning ? (
        <>
          <Button isPending>Read</Button>
          <Button isPending>Write</Button>
          <Chain />
        </>
      ) : null}
    </div>
  );
}

/** Steps as an interval does, its callback always under the same timer. */
class TestInterval extends AsyncResource {
  steps = 0;

  constructor() {
    super("Timeout");
  }

  /** As on a timer of Node. */
  refresh(): this {
    return this;
  }

  step(run: () => void): void {
    this.steps += 1;
    this.runInAsyncScope(run);
  }
}

/** On a slow machine: by the time a frame is drawn the next step is due. */
function OwnClock({ interval }: { readonly interval: TestInterval }): ReactElement {
  const [steps, setSteps] = useState(0);
  useEffect(() => {
    queueMicrotask(() => interval.step(() => setSteps(steps + 1)));
  }, [interval, steps]);
  return <div>{`steps ${steps}`}</div>;
}

/** Waits on a slow machine: at every turn of the event loop the spinners have a next step due. */
async function onSlowMachine(call: Promise<void>): Promise<string> {
  const returns: string[] = [];
  void call.then(() => returns.push("returned"));
  for (let turn = 0; turn < ENDLESS && returns.length === 0; turn += 1) {
    await nextTurn();
    vi.advanceTimersByTime(STEP_MS);
  }
  return returns[0] ?? "has no end";
}

describe("user.keyboard while something keeps drawing", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await view?.unmount();
    view = undefined;
  });

  it("returns with what the key caused on the screen while buttons are pending", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    view = await render(<ImportScreen />);
    const pressed = view.user.keyboard("{Enter}");

    await expect(onSlowMachine(pressed)).resolves.toBe("returned");
    expect(view.frame()).toContain(`link ${CHAIN}`);
  });

  it("does not follow the steps of an app's own interval", async () => {
    const interval = new TestInterval();
    view = await render(
      <div className="flex flex-col">
        <OwnClock interval={interval} />
        <ImportScreen />
      </div>,
    );
    const before = interval.steps;

    await view.user.keyboard("{Enter}");

    expect(interval.steps - before).toBeLessThan(FOLLOWED);
    expect(view.frame()).toContain(`link ${CHAIN}`);
  });

  it("returns while an app keeps drawing for no known reason", async () => {
    let framesWritten = 0;
    await settle({
      get snapshot() {
        return { frameId: null, framesWritten, inputEvents: 0, state: "active" as const };
      },
      whenIdle: () => {
        framesWritten += 1;
        return Promise.resolve();
      },
    });
    expect(framesWritten).toBeGreaterThan(CHAIN);
  });
});
