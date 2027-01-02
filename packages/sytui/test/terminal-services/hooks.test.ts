import { EventEmitter } from "node:events";
import { createElement, useEffect, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import {
  detectEnvironment,
  run,
  Text,
  useApp,
  useEnvironment,
  useNotify,
  type RunOptions,
  type SytuiEnvironment,
  type SytuiNotifyReceipt,
} from "@synthryn/sytui";

interface Seen {
  environments: SytuiEnvironment[];
  receipt?: SytuiNotifyReceipt;
}

function terminalOptions(): RunOptions {
  const input = Object.assign(new EventEmitter(), {
    isTTY: true,
    columns: 30,
    rows: 4,
    isRaw: false,
    pause: (): void => undefined,
    resume: (): void => undefined,
    setRawMode: () => input,
  });
  const output = Object.assign(new EventEmitter(), {
    isTTY: true,
    columns: 30,
    rows: 4,
    write: (): boolean => true,
  });
  return {
    advanced: {
      input,
      output,
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      interrupts: { enabled: false },
    },
  };
}

async function runScreen(config: RunOptions): Promise<Seen> {
  const seen: Seen = { environments: [] };
  function Screen(): ReactElement {
    const app = useApp();
    const notify = useNotify();
    const environment = useEnvironment();
    seen.environments.push(environment);
    useEffect(() => {
      void notify({ title: "Build", body: "done" }).then((receipt) => {
        seen.receipt = receipt;
        app.exit();
        return undefined;
      });
    }, [app, notify]);
    return createElement(Text, null, "ready");
  }
  const handle = run(createElement(Screen), { ...terminalOptions(), ...config });
  await expect(handle.waitUntilExit()).resolves.toMatchObject({ outcome: "closed" });
  return seen;
}

describe("terminal service hooks", () => {
  it("useEnvironment returns the detected environment, the same object while nothing changes", async () => {
    const seen = await runScreen({});
    const [first] = seen.environments;
    expect(first?.terminal).toEqual(
      detectEnvironment({ environment: { TERM: "xterm-256color" } }).terminal,
    );
    expect(new Set(seen.environments).size).toBe(1);
  });

  it("the notifications setting decides whether notify emits", async () => {
    expect((await runScreen({ notifications: "off" })).receipt).toMatchObject({
      emitted: false,
      reason: "disabled",
    });
    const forced = (await runScreen({ notifications: "osc9" })).receipt;
    expect(forced).not.toMatchObject({ reason: "disabled" });
    expect(forced).toHaveProperty("emitted");
  });
});
