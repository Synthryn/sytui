/** @jsxImportSource @synthryn/sytui */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SytuiApp } from "../src/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import type * as Drain from "../src/host/native-scheduler-drain.ts";
import { eventually } from "./support/eventually.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";

const handedOver = vi.hoisted(() => ({ keys: 0 }));

// Native hands over what it has ready: how many keys that are at once depends on the machine.
vi.mock("../src/host/native-scheduler-drain.ts", async (load) => {
  const drain = await load<typeof Drain>();
  return {
    ...drain,
    drainNativeInputSource: async (options: Parameters<typeof Drain.drainNativeInputSource>[0]) => {
      const drained = await drain.drainNativeInputSource({ ...options, maxDrain: 1 });
      handedOver.keys += drained.inputDrained;
      return drained;
    },
  };
});

/** More keys than frames may wait, in one read. */
const KEYS = 200;

let app: SytuiApp<null> | null = null;

describe("a key handler that is slow and asynchronous", () => {
  afterEach(async () => {
    await app?.close();
    app = null;
  });

  it("gets every key of one read, in order, though native hands them over one by one", async () => {
    const input = new TestInput();
    const keys: string[] = [];
    const caughtUp = Promise.withResolvers<void>();
    app = createHostedApp({
      ...appOptions(input, new TestOutput()),
      interactionOptions: {
        onKeyAsync: async (event) => {
          keys.push(event.key);
          await caughtUp.promise;
          return true;
        },
      },
      element: <div>page</div>,
    });
    await app.start();
    const run = app.run();

    input.emit("data", Buffer.from("\u001b[A\u001b[B".repeat(KEYS / 2)));
    // All of them wait behind the one that is being handled.
    await eventually(() => expect(handedOver.keys).toBeGreaterThanOrEqual(KEYS));
    expect(keys).toHaveLength(1);
    caughtUp.resolve();
    await eventually(() => expect(keys).toHaveLength(KEYS));

    expect(keys).toEqual(Array.from({ length: KEYS / 2 }, () => ["ArrowUp", "ArrowDown"]).flat());
    expect(app.lastError).toBeNull();
    await app.close();
    await expect(run).resolves.toMatchObject({ outcome: "closed" });
  });
});
