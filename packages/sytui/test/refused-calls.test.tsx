/** @jsxImportSource @synthryn/sytui */
import { afterEach, describe, expect, it } from "vitest";
import type { SytuiApp } from "../src/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { eventually } from "./support/eventually.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";

let app: SytuiApp<null> | null = null;

describe("a key hook that waits for the app to be idle", () => {
  afterEach(async () => {
    await app?.close();
    app = null;
  });

  it("has its call refused, and the app goes on", async () => {
    const input = new TestInput();
    const keys: string[] = [];
    const refusals: unknown[] = [];
    app = createHostedApp({
      ...appOptions(input, new TestOutput()),
      interactionOptions: {
        onKeyAsync: async (event) => {
          keys.push(event.key);
          await app?.whenIdle().catch((cause: unknown) => refusals.push(cause));
          return true;
        },
      },
      element: <div>page</div>,
    });
    await app.start();
    const run = app.run();

    input.emit("data", Buffer.from("a"));
    await eventually(() => expect(refusals).toHaveLength(1));
    input.emit("data", Buffer.from("b"));
    await eventually(() => expect(keys).toEqual(["a", "b"]));

    expect(String(refusals[0])).toContain("return from the callback before awaiting that work");
    expect(app.lastError).toBeNull();
    await app.close();
    await expect(run).resolves.toMatchObject({ outcome: "closed" });
  });
});
