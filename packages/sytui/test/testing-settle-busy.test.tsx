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
    await expect(onSlowMachine(view.user.keyboard("{Enter}"))).resolves.toBe("returned");
    expect(view.frame()).toContain(`link ${CHAIN}`);
  });

  it("returns while an app draws on a clock of its own", async () => {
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
